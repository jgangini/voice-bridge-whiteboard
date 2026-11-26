#requires -Version 5.1
<#
.SYNOPSIS
Sends a synthetic English sentence to the local bridge and saves the translated voice.
.DESCRIPTION
Uses a Windows synthetic voice and the incoming translation channel by default.
Preview sends a Spanish sample to the outgoing channel. A translated test uses
Soniox STT, translation and TTS. Reports the delay from the last audible input
frame to the first translated PCM received by the test client.
.EXAMPLE
powershell.exe -NoProfile -File .\scripts\test-voice.ps1 -OutputPath .\translated.wav
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$OutputPath,

    [ValidateRange(1, 65535)]
    [int]$Port = 18765,

    [ValidateSet('Incoming', 'Preview')]
    [string]$Mode = 'Incoming'
)

$ErrorActionPreference = 'Stop'
$path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ([IO.Path]::GetExtension($path) -ine '.wav' -or
    -not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($path)) -or [IO.File]::Exists($path)) {
    throw 'Choose a new .wav output file in an existing directory.'
}

$voiceLanguage = if ($Mode -eq 'Preview') { '80A' } else { '409' }
$phrase = if ($Mode -eq 'Preview') { 'El tren llega a mediodia.' } else { 'The train arrives at noon.' }
$route = if ($Mode -eq 'Preview') { '/ws/audio' } else { '/ws/listen' }
$stage = "local speech synthesis (Windows voice language $voiceLanguage)"
$socket = $null
$deadline = $null
$translated = $null
$message = $null
$temporaryPath = $null

function Receive-VoicePacket($State) {
    $chunk = $State.Pending.GetAwaiter().GetResult()
    if ($chunk.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) {
        throw 'Engine closed before the translated audio completed.'
    }
    if ($message.Length + $chunk.Count -gt 16 + $maxPcmBytes) { throw 'Oversized bridge message' }
    $message.Write($buffer, 0, $chunk.Count)
    if ($chunk.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Binary -and
        $message.Length -gt 16 -and $null -eq $State.FirstAudioMs) {
        $State.FirstAudioMs = $clock.ElapsedMilliseconds
    }
    if ($chunk.EndOfMessage) {
        $bytes = $message.ToArray()
        $message.SetLength(0)
        if ($chunk.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Text) {
            $event = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -ErrorAction SilentlyContinue
            if ($event.type -eq 'outgoing_mode' -and $event.direct) {
                throw 'Choose different spoken and outgoing languages to test translation.'
            }
            if ($event.type -eq 'translated_audio') {
                if ($event.phase -eq 'start') { $State.Streaming = $true }
                if ($event.phase -eq 'end' -and $State.Streaming) { $State.Complete = $true }
            }
        } else {
            $length = $bytes.Length - 16
            if ($length -le 0 -or $length % 2 -ne 0 -or
                [BitConverter]::ToUInt16($bytes, 4) -ne 48000 -or
                [BitConverter]::ToUInt16($bytes, 6) -ne 1 -or
                $translated.Length + $length -gt $maxPcmBytes) { throw 'Invalid bridge PCM' }
            $translated.Write($bytes, 16, $length)
            if (-not $State.Streaming) { $State.Complete = $true }
        }
    }
    if (-not $State.Complete) {
        $State.Pending = $socket.ReceiveAsync([ArraySegment[byte]]::new($buffer), $token)
    }
}

try {
    $speaker = New-Object -ComObject SAPI.SpVoice
    $voices = $speaker.GetVoices("Language=$voiceLanguage")
    if ($voices.Count -eq 0) { throw 'Missing voice' }
    $speaker.Voice = $voices.Item(0)
    $stream = New-Object -ComObject SAPI.SpMemoryStream
    $format = New-Object -ComObject SAPI.SpAudioFormat
    $format.Type = 18 # SAPI SAFT16kHz16BitMono
    $stream.Format = $format
    $speaker.AudioOutputStream = $stream
    $null = $speaker.Speak($phrase, 1)
    if (-not $speaker.WaitUntilDone(10000)) { throw 'Speech timed out' }
    [byte[]]$speech = $stream.GetData()
    if ($speech.Length -lt 3200 -or $speech.Length % 2 -ne 0) { throw 'Incomplete speech' }

    $stage = 'connecting to the local engine (check that the selected channel is free)'
    $socket = [Net.WebSockets.ClientWebSocket]::new()
    $socket.Options.SetRequestHeader('X-Voice-Bridge-Audio', 'stream-v1')
    $deadline = [Threading.CancellationTokenSource]::new(45000)
    $token = $deadline.Token
    $null = $socket.ConnectAsync([uri]"ws://127.0.0.1:$Port$route", $token).GetAwaiter().GetResult()

    $stage = 'streaming generated speech and trailing silence'
    $bytesPerFrame = 640 # 20 ms of 16 kHz, 16-bit mono PCM
    $speechFrames = [int][Math]::Ceiling($speech.Length / $bytesPerFrame)
    $lastAudibleByte = $speech.Length - 2
    while ($lastAudibleByte -ge 0 -and [Math]::Abs([int][BitConverter]::ToInt16($speech, $lastAudibleByte)) -lt 256) {
        $lastAudibleByte -= 2
    }
    if ($lastAudibleByte -lt 0) { throw 'No audible synthetic input' }
    $lastAudibleFrame = [int][Math]::Floor($lastAudibleByte / $bytesPerFrame)
    $lastAudibleSentMs = $null
    $startNanoseconds = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() * [long]1000000
    $translated = [IO.MemoryStream]::new()
    $message = [IO.MemoryStream]::new()
    $buffer = [byte[]]::new(16384)
    $maxPcmBytes = 40 * 48000 * 2
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $receive = @{
        Pending = $socket.ReceiveAsync([ArraySegment[byte]]::new($buffer), $token)
        FirstAudioMs = $null
        Streaming = $false
        Complete = $false
    }
    for ($i = 0; $i -lt $speechFrames + 150; $i++) {
        $delay = $i * 20 - $clock.ElapsedMilliseconds
        if ($delay -gt 0) { [Threading.Thread]::Sleep([int]$delay) }
        $frame = [byte[]]::new(16 + $bytesPerFrame)
        [BitConverter]::GetBytes([uint32]$i).CopyTo($frame, 0)
        [BitConverter]::GetBytes([uint16]16000).CopyTo($frame, 4)
        [BitConverter]::GetBytes([uint16]1).CopyTo($frame, 6)
        [BitConverter]::GetBytes([uint64]($startNanoseconds + [long]$i * 20000000)).CopyTo($frame, 8)
        if ($i -lt $speechFrames) {
            $offset = $i * $bytesPerFrame
            $count = [Math]::Min($bytesPerFrame, $speech.Length - $offset)
            [Buffer]::BlockCopy($speech, $offset, $frame, 16, $count)
        }
        $null = $socket.SendAsync([ArraySegment[byte]]::new($frame),
            [Net.WebSockets.WebSocketMessageType]::Binary, $true, $token).GetAwaiter().GetResult()
        if ($i -eq $lastAudibleFrame) { $lastAudibleSentMs = $clock.ElapsedMilliseconds }
        while (-not $receive.Complete -and $receive.Pending.IsCompleted) {
            Receive-VoicePacket $receive
        }
        if ($receive.Complete) { break }
    }

    $stage = 'receiving a translated utterance (check the engine log if the service timed out or closed)'
    while (-not $receive.Complete) { Receive-VoicePacket $receive }

    $stage = 'validating 48 kHz mono PCM and audible signal'
    $response = $translated.ToArray()
    $pcmLength = $response.Length
    if ($pcmLength -lt 9600 -or $pcmLength % 2 -ne 0 -or
        $null -eq $lastAudibleSentMs -or $null -eq $receive.FirstAudioMs) { throw 'Incomplete audio or timing' }
    $audibleSamples = 0
    for ($i = 0; $i -lt $response.Length -and $audibleSamples -lt 480; $i += 2) {
        if ([Math]::Abs([int][BitConverter]::ToInt16($response, $i)) -gt 256) { $audibleSamples++ }
    }
    if ($audibleSamples -lt 480) { throw 'No audible signal' }
    $null = $socket.CloseOutputAsync([Net.WebSockets.WebSocketCloseStatus]::NormalClosure,
        'complete', $token).GetAwaiter().GetResult()

    $stage = 'writing the output WAV'
    $temporaryPath = [IO.Path]::Combine([IO.Path]::GetDirectoryName($path), [IO.Path]::GetRandomFileName())
    $file = [IO.File]::Open($temporaryPath, [IO.FileMode]::CreateNew)
    $writer = [IO.BinaryWriter]::new($file)
    try {
        $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
        $writer.Write([int](36 + $pcmLength))
        $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $writer.Write([int]16)
        $writer.Write([uint16]1)
        $writer.Write([uint16]1)
        $writer.Write([int]48000)
        $writer.Write([int]96000)
        $writer.Write([uint16]2)
        $writer.Write([uint16]16)
        $writer.Write([Text.Encoding]::ASCII.GetBytes('data'))
        $writer.Write([int]$pcmLength)
        $writer.Write($response)
    } finally { $writer.Dispose() }
    [IO.File]::Move($temporaryPath, $path)
    Write-Output ('Saved {0:N2} seconds of translated audio to {1}' -f ($pcmLength / 96000), $path)
    Write-Output ('After audible input to first translated PCM: {0} ms' -f ($receive.FirstAudioMs - $lastAudibleSentMs))
} catch {
    throw "Voice smoke test failed while $stage."
} finally {
    if ($socket) { $socket.Dispose() }
    if ($deadline) { $deadline.Dispose() }
    if ($translated) { $translated.Dispose() }
    if ($message) { $message.Dispose() }
    if ($temporaryPath -and [IO.File]::Exists($temporaryPath)) { [IO.File]::Delete($temporaryPath) }
}

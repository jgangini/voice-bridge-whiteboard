import { useEffect, useState } from "react";
import playIcon from "../../assets/lucide-play.svg?no-inline";
import type { Send } from "./bridge";

export function SamplePlayback({ send, disabled, onError }: {
  send: Send;
  disabled: boolean;
  onError: (message: string) => void;
}) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (disabled) {
      setPlaying(false);
      return;
    }
    if (!playing) return;

    let current = true;
    let url: string | undefined;
    let player: HTMLAudioElement | undefined;
    const finish = () => setPlaying(false);
    const fail = (error: unknown) => {
      if (!current) return;
      onError(typeof error === "string" ? error : "Could not play the recorded sample.");
      finish();
    };

    void send({ action: "preview_voice_sample" }).then((bytes) => {
      if (!current) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      player = new Audio(url);
      player.onended = finish;
      player.onerror = () => fail(null);
      return player.play();
    }).catch(fail);

    return () => {
      current = false;
      if (player) {
        player.onended = null;
        player.onerror = null;
        player.pause();
        player.removeAttribute("src");
      }
      if (url) URL.revokeObjectURL(url);
    };
  }, [disabled, onError, playing, send]);

  const label = playing ? "Stop sample playback" : "Play recorded sample";
  return <button className="icon-button" data-ui="play-recorded-sample" aria-label={label}
    title={label} disabled={disabled} onClick={() => {
      if (!playing) onError("");
      setPlaying(!playing);
    }}>
    {playing ? <span className="stop-icon" aria-hidden="true" /> : <img src={playIcon} alt="" />}
  </button>;
}

use std::borrow::Cow;

pub(super) fn for_synthesis<'a>(text: &'a str, language: &str) -> Cow<'a, str> {
    if language != "en" || !text.contains(':') {
        return Cow::Borrowed(text);
    }

    let trimmed = text.trim();
    let mut previous = "";
    let mut offset = 0;
    let mut copied = 0;
    let mut result = String::new();

    for piece in text.split_inclusive(char::is_whitespace) {
        let word = piece.trim_end();
        if word.contains(':') {
            let with_suffix = text[offset + piece.len()..]
                .split_whitespace()
                .next()
                .is_some_and(|next| {
                    let next = next.trim_end_matches(['.', ',', '!', '?', ';', ')', '"', '”']);
                    ["am", "pm", "a.m", "p.m"]
                        .iter()
                        .any(|suffix| next.eq_ignore_ascii_case(suffix))
                });
            let has_time_context = with_suffix
                || word == trimmed
                || ["at", "by", "until", "around"]
                    .iter()
                    .any(|cue| previous.eq_ignore_ascii_case(cue));
            let front = word.trim_start_matches(['(', '"', '“']);
            let clock = front.trim_end_matches(['.', ',', '!', '?', ';', ')', '"', '”']);
            if has_time_context && let Some(spoken) = clock_words(clock, with_suffix) {
                let start = offset + word.len() - front.len();
                result.push_str(&text[copied..start]);
                result.push_str(&spoken);
                copied = start + clock.len();
            }
        }
        if !word.is_empty() {
            previous = word;
        }
        offset += piece.len();
    }

    if copied == 0 {
        return Cow::Borrowed(text);
    }
    result.push_str(&text[copied..]);
    Cow::Owned(result)
}

fn clock_words(clock: &str, with_suffix: bool) -> Option<String> {
    let (hours, minutes) = clock.split_once(':')?;
    if minutes.len() != 2 {
        return None;
    }
    spoken_time(clock_number(hours)?, clock_number(minutes)?, with_suffix)
}

pub(super) fn spanish_answer_for_synthesis(text: &str) -> Option<String> {
    let trimmed = text.trim_start();
    let answer = trimmed.trim_end_matches(|c: char| c.is_whitespace() || ".!?".contains(c));
    let mut words = answer.split_whitespace();
    let hours = clock_number(words.next()?)?;
    if !words.next()?.eq_ignore_ascii_case("and") {
        return None;
    }
    let minutes = clock_number(words.next()?)?;
    if words.next().is_some() || hours == 0 || minutes == 0 {
        return None;
    }
    let spoken = spoken_time(hours, minutes, false)?;
    let leading = &text[..text.len() - trimmed.len()];
    Some(format!("{leading}{spoken}{}", &trimmed[answer.len()..]))
}

fn clock_number(value: &str) -> Option<usize> {
    if !(1..=2).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn spoken_time(hours: usize, minutes: usize, with_suffix: bool) -> Option<String> {
    if hours > 23 || minutes > 59 || (with_suffix && !(1..=12).contains(&hours)) {
        return None;
    }
    if hours == 0 {
        return Some(if minutes == 0 {
            "midnight".into()
        } else {
            format!("twelve {} AM", minute_words(minutes))
        });
    }

    let hours_word = number_words(hours);
    Some(match minutes {
        0 if with_suffix => hours_word,
        0 if hours > 12 => format!("{hours_word} hundred"),
        0 => format!("{hours_word} o'clock"),
        _ => format!("{hours_word} {}", minute_words(minutes)),
    })
}

fn minute_words(minutes: usize) -> String {
    let words = number_words(minutes);
    if minutes < 10 {
        format!("oh {words}")
    } else {
        words
    }
}

fn number_words(number: usize) -> String {
    const BELOW_TWENTY: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 4] = ["twenty", "thirty", "forty", "fifty"];

    if number < 20 {
        return BELOW_TWENTY[number].into();
    }
    let tens = TENS[number / 10 - 2];
    if number.is_multiple_of(10) {
        tens.into()
    } else {
        format!("{tens}-{}", BELOW_TWENTY[number % 10])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_answer_requires_two_numbers_in_clock_range() {
        assert_eq!(
            spanish_answer_for_synthesis(" 9 and 5! ").unwrap(),
            " nine oh five! "
        );
        assert_eq!(
            spanish_answer_for_synthesis("13 and 45.").unwrap(),
            "thirteen forty-five."
        );
        for text in [
            "9 and 15 chairs.",
            "Codes 9 and 15.",
            "9 and 15 and 20.",
            "9, and 15.",
            "19 and 90.",
            "9 and 0.",
            "24 and 15.",
            "009 and 15.",
        ] {
            assert!(spanish_answer_for_synthesis(text).is_none(), "{text}");
        }
    }

    #[test]
    fn reads_english_clock_times_without_swallowing_punctuation_or_numbers() {
        for (text, expected) in [
            (
                "At 9:15, with 19 guests.",
                "At nine fifteen, with 19 guests.",
            ),
            ("  9:15. ", "  nine fifteen. "),
            ("By  \t(09:05), please.", "By  \t(nine oh five), please."),
            ("19:15", "nineteen fifteen"),
            ("at 9:00", "at nine o'clock"),
            ("9:00  PM", "nine  PM"),
            ("At 19:00.", "At nineteen hundred."),
            ("At 00:00.", "At midnight."),
            ("At 00:05.", "At twelve oh five AM."),
            (
                "At 9:15 p.m. or at 10:42.",
                "At nine fifteen p.m. or at ten forty-two.",
            ),
        ] {
            assert_eq!(for_synthesis(text, "en"), expected);
        }
    }

    #[test]
    fn preserves_other_languages_and_numeric_formats() {
        for (text, language) in [
            ("A las 9:15.", "es"),
            ("19 people and 90 seats.", "en"),
            ("ratio 9:15 and score 2:10", "en"),
            ("John 9:15", "en"),
            ("See video at 9:15:30", "en"),
            ("Found at https://example.com/9:15.", "en"),
            ("At ID-9:15, code 00019, $9.15 and 2026-11-23.", "en"),
            ("At 9:60, 24:15 and at +9:15", "en"),
            ("At 19:15 pm", "en"),
        ] {
            assert!(
                matches!(for_synthesis(text, language), Cow::Borrowed(original) if original == text)
            );
        }
    }
}

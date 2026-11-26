pub const FILE_NAME: &str = "outgoing-voice";

pub fn is_voice_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_ascii_hyphenated_uuids() {
        let valid = "A1b2c3D4-0000-1111-2222-334455667788";
        assert!(is_voice_id(valid));
        for invalid in [
            "",
            "Adrian",
            "A1b2c3D4000011112222334455667788",
            "A1b2c3D40-000-1111-2222-334455667788",
            "A1b2c3D4-0000-1111-2222-33445566778g",
            "A1b2c3D4-0000-1111-2222-3344556677é",
        ] {
            assert!(!is_voice_id(invalid));
        }
    }
}

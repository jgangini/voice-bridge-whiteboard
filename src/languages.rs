use serde::{Deserialize, Serialize};

pub const OPTIONS: &[(&str, &str)] = &[
    ("en", "English"),
    ("fr", "French"),
    ("de", "German"),
    ("it", "Italian"),
    ("pt", "Portuguese"),
    ("es", "Spanish"),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Languages {
    pub native: String,
    pub outgoing: String,
    pub incoming: String,
}

impl Default for Languages {
    fn default() -> Self {
        Self {
            native: "es".into(),
            outgoing: "en".into(),
            incoming: "es".into(),
        }
    }
}

impl Languages {
    pub fn validate(&self) -> Result<(), String> {
        for code in [&self.native, &self.outgoing, &self.incoming] {
            if !OPTIONS.iter().any(|&(supported, _)| supported == code) {
                return Err("Choose a supported language for each setting.".into());
            }
        }
        Ok(())
    }
}

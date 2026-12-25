pub mod catalog;
pub mod inbox;
pub mod ocr;
pub mod parse;
pub mod practice;
pub mod question;
pub mod settings;

pub use catalog::*;
pub use inbox::*;
pub use ocr::*;
pub use parse::*;
pub use practice::*;
pub use question::*;
pub use settings::*;

use chrono::{SecondsFormat, Utc};
use uuid::Uuid;

/// 当前 UTC 时间，RFC 3339（毫秒精度，Z 结尾）
pub fn now_utc() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    Uuid::new_v4().to_string()
}

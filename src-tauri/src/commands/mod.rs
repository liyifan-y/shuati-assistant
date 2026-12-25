pub mod backup;
pub mod catalog;
pub mod import;
pub mod inbox;
pub mod ocr;
pub mod parse;
pub mod pdf;
pub mod practice;
pub mod review;
pub mod settings;

use std::sync::Arc;

use crate::context::AppCtx;

pub type Ctx<'a> = tauri::State<'a, Arc<AppCtx>>;

//! One log file, two writers — the Rust half (S0-2.2).
//!
//! AC3 asks for evidence that the log file exists and contains **both** `source=ui` and
//! `source=rs` records. Two independent appenders on one file would make that a per-platform
//! gamble, so this module gives the file exactly one owner: [`LogSink`]. Everything that wants to
//! write goes through it.
//!
//! * **`source=rs`** — `tracing` events, captured by [`LogBridge`] and formatted here.
//! * **`source=ui`** — the frontend's `log_error` command, which calls [`LogSink::write_line`]
//!   directly (a webview cannot open files, architecture rules 6 and 8).
//!
//! The writer is a plain `std::fs::File` opened in append mode and held behind a `Mutex`. Each
//! record is one `write_all` followed by a `flush`, so a record that has returned from
//! [`LogSink::write_line`] is already on disk and a crash cannot lose the line that explains it.
//! The cost is that a slow disk slows the caller: accepted for M0 because a record is one short
//! line, and revisited in M1 with `tracing-appender`'s channel if profiling ever shows a command
//! blocking on the log.
//!
//! ## Why the line format is hand-rolled
//!
//! `tracing-subscriber`'s default format prints the target, the span context and a timestamp with
//! local-time rules that vary by platform. The story fixes the fields — timestamp, level, source,
//! code — and a test asserts them literally. Formatting one line ourselves costs twenty lines and
//! makes the assertion exact, which is the whole point of a log the frontend also writes to.
//!
//! ## Why no `chrono`
//!
//! One timestamp format does not justify a calendar dependency (architecture rule 10 is about
//! licences, but the same instinct applies to weight). [`format_timestamp`] implements the
//! days-to-civil conversion directly; it is pure, and tested against known instants.

use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Metadata, Subscriber};

/// File name of the single log file, inside the app log directory.
pub const LOG_FILE_NAME: &str = "stackits.log";

/// Which half of the system produced a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The Rust host (`tracing`).
    Rs,
    /// The frontend, relayed by the `log_error` command.
    Ui,
}

impl Source {
    /// Wire spelling used in the file. Stable: a log reader greps for these.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rs => "rs",
            Self::Ui => "ui",
        }
    }
}

/// Severity of a record.
///
/// Deliberately smaller than [`tracing::Level`]: the file is read by a human, and `TRACE`/`DEBUG`
/// records are filtered out before they reach it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Normal operation.
    Info,
    /// Something was ignored or degraded.
    Warn,
    /// Something failed.
    Error,
}

impl Level {
    /// Wire spelling used in the file.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }
}

impl From<tracing::Level> for Level {
    fn from(level: tracing::Level) -> Self {
        match level {
            tracing::Level::ERROR => Self::Error,
            tracing::Level::WARN => Self::Warn,
            // DEBUG and TRACE are below the file's threshold; mapping them to INFO keeps the
            // conversion total instead of inventing a fourth severity.
            tracing::Level::INFO | tracing::Level::DEBUG | tracing::Level::TRACE => Self::Info,
        }
    }
}

/// The single owner of the log file.
///
/// Constructed once at start-up with the app log directory, then shared through Tauri state as an
/// `Arc` so both the commands and the `tracing` layer can reach it.
pub struct LogSink {
    writer: Mutex<fs::File>,
    path: PathBuf,
}

impl fmt::Debug for LogSink {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The writer is an open file handle, whose `Debug` output is a path repeated from the
        // field below; formatting it would be noise.
        formatter
            .debug_struct("LogSink")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl LogSink {
    /// Open (or create) `<dir>/stackits.log`, creating `dir` when it does not exist.
    ///
    /// # Errors
    ///
    /// Returns the `io` error from `create_dir_all` when the log directory cannot be created. The
    /// caller decides what that means: the shell logs to stderr and continues, because a broken
    /// log directory must not keep an offline-first editor from opening.
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = dir.join(LOG_FILE_NAME);
        // Append rather than truncate: a restart must not destroy the records that explain why it
        // restarted. `create(true)` makes the first run create the file.
        let file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        Ok(Self {
            writer: Mutex::new(file),
            path,
        })
    }

    /// Path of the file this sink writes to. Exposed so start-up can report where the log went.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Append one record.
    ///
    /// Write failures are swallowed on purpose: a logger that panics or returns an error takes the
    /// application down with it, and the alternative — propagating `io::Error` from a logging call
    /// inside an error path — turns one failure into two. The record is lost, the app is not.
    pub fn write_line(&self, level: Level, source: Source, code: &str, message: &str) {
        let line = format_line(SystemTime::now(), level, source, code, message);
        if let Ok(mut writer) = self.writer.lock() {
            if writer.write_all(line.as_bytes()).is_err() {
                return;
            }
            // Flush inside the lock so concurrent writers cannot interleave a half-written line
            // from one record with a whole line from another.
            let _ = writer.flush();
        }
    }

    /// Append a record with its detail rendered as JSON.
    ///
    /// A separate method rather than a `format!` at each call site so the quoting rule lives in one
    /// place: the detail is untrusted input from the frontend.
    pub fn write_with_detail(
        &self,
        level: Level,
        source: Source,
        code: &str,
        message: &str,
        detail: Option<&serde_json::Value>,
    ) {
        let rendered = match detail {
            Some(value) => format!("{message} detail={value}"),
            None => message.to_owned(),
        };
        self.write_line(level, source, code, &rendered);
    }
}

/// The sink shared between the `tracing` subscriber and the Tauri commands.
///
/// One `Arc` rather than two handles because the file has one owner (see the module docs): the
/// subscriber holds a clone, the commands reach the original through [`LogState`].
pub type SharedSink = std::sync::Arc<LogSink>;

/// Tauri state carrying the sink, or its absence.
///
/// `Option` rather than a bare sink on purpose: the app log directory can be unwritable (a locked
/// profile, a read-only volume), and an offline-first editor must still open. The `log_error`
/// command then answers with a code instead of panicking on missing state.
#[derive(Debug, Clone)]
pub struct LogState(Option<SharedSink>);

impl LogState {
    /// Wrap an opened sink, or `None` when opening failed.
    #[must_use]
    pub const fn new(sink: Option<SharedSink>) -> Self {
        Self(sink)
    }

    /// The sink, when the file was opened at start-up.
    #[must_use]
    pub fn sink(&self) -> Option<&LogSink> {
        self.0.as_deref()
    }
}

/// Format one record as a single line.
///
/// Layout: `<RFC3339 timestamp> level=<LEVEL> source=<rs|ui> code=<CODE> msg="<escaped>"`.
/// One record is one line because the message is escaped: a frontend that sends a newline cannot
/// forge a second record.
#[must_use]
pub fn format_line(
    at: SystemTime,
    level: Level,
    source: Source,
    code: &str,
    message: &str,
) -> String {
    format!(
        "{} level={} source={} code={} msg=\"{}\"\n",
        format_timestamp(at),
        level.as_str(),
        source.as_str(),
        code,
        escape_message(message)
    )
}

/// Escape a message so it cannot span lines or forge the field prefix.
fn escape_message(message: &str) -> String {
    let mut out = String::with_capacity(message.len());
    for character in message.chars() {
        match character {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out
}

/// Render `at` as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
///
/// UTC always, never local time: two machines comparing logs should not have to know each other's
/// timezone. Sub-second precision is kept because a start-up burst of records lands in one second.
#[must_use]
pub fn format_timestamp(at: SystemTime) -> String {
    let elapsed = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let seconds = elapsed.as_secs();
    let millis = elapsed.subsec_millis();

    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let second_of_day = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = second_of_day / 3_600;
    let minute = (second_of_day % 3_600) / 60;
    let second = second_of_day % 60;

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Convert days since 1970-01-01 into a civil date.
///
/// Howard Hinnant's `civil_from_days`, which is exact for the whole proleptic Gregorian calendar
/// and needs no lookup tables.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = u64::try_from(shifted - era * 146_097).unwrap_or(0);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = i64::try_from(year_of_era).unwrap_or(0) + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = u32::try_from(day_of_year - (153 * month_prime + 2) / 5 + 1).unwrap_or(1);
    let month = u32::try_from(if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    })
    .unwrap_or(1);
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

/// `tracing` subscriber that forwards `source=rs` events into the sink.
///
/// Implemented against [`Subscriber`] directly rather than as a
/// `tracing_subscriber::Layer`: a layer only exists inside that crate's `registry`, and the whole
/// point of this module is to keep the dependency set to `tracing` alone. The trait's required
/// methods are five, four of which are no-ops here because the file format has no span structure.
///
/// Only two fields are captured by name — `code` and `message` — because those are the two the log
/// format prints. Any other field is dropped rather than rendered as `key=value` noise: the file is
/// read by a human looking for one code at a time.
pub struct LogBridge {
    sink: std::sync::Arc<LogSink>,
}

impl LogBridge {
    /// Wrap `sink` in a subscriber.
    #[must_use]
    pub fn new(sink: std::sync::Arc<LogSink>) -> Self {
        Self { sink }
    }
}

/// Collects the two named fields of a `tracing` event.
#[derive(Default)]
struct CapturedFields {
    code: Option<String>,
    message: Option<String>,
}

impl Visit for CapturedFields {
    fn record_str(&mut self, field: &Field, value: &str) {
        match field.name() {
            "code" => self.code = Some(value.to_owned()),
            other => {
                if other == "message" {
                    self.message = Some(value.to_owned());
                }
            },
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        // A `tracing::info!(code = "X", "text")` records the message through this method as the
        // `Format` wrapper of a string, whose `Debug` output is the quoted string. Strip the quotes
        // so the file does not read `msg="\"text\""`.
        let rendered = format!("{value:?}");
        let unquoted = rendered
            .strip_prefix('"')
            .and_then(|inner| inner.strip_suffix('"'))
            .map_or(rendered.clone(), str::to_owned);
        match field.name() {
            "code" => self.code = Some(unquoted),
            other => {
                if other == "message" {
                    self.message = Some(unquoted);
                }
            },
        }
    }
}

impl Subscriber for LogBridge {
    /// `INFO` and above reach the file; `DEBUG`/`TRACE` are dropped at the source so a chatty
    /// dependency cannot flood the log or pay the lock.
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        *metadata.level() <= tracing::Level::INFO
    }

    /// Spans carry no information in this format, so every span maps to the same inert id.
    fn new_span(&self, _span: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }

    fn record(&self, _span: &Id, _values: &Record<'_>) {}

    fn record_follows_from(&self, _span: &Id, _follows: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let mut fields = CapturedFields::default();
        event.record(&mut fields);
        self.sink.write_line(
            Level::from(*event.metadata().level()),
            Source::Rs,
            fields.code.as_deref().unwrap_or("LOG"),
            fields.message.as_deref().unwrap_or(""),
        );
    }

    fn enter(&self, _span: &Id) {}

    fn exit(&self, _span: &Id) {}
}

/// Install [`LogBridge`] as the process-wide subscriber.
///
/// # Errors
///
/// Returns the `tracing` error when a global subscriber is already installed. That happens in
/// tests that install their own subscriber; it is not a fault the shell needs to act on, so the
/// caller logs to stderr and continues.
pub fn init_tracing(
    sink: std::sync::Arc<LogSink>,
) -> Result<(), tracing::subscriber::SetGlobalDefaultError> {
    tracing::subscriber::set_global_default(LogBridge::new(sink))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use std::time::Duration;

    fn at(seconds: u64, millis: u32) -> SystemTime {
        UNIX_EPOCH + Duration::new(seconds, millis * 1_000_000)
    }

    /// The epoch and two hand-checked instants. Getting these from a live clock would make the test
    /// pass by construction, which is the 防错自检 D failure mode in time form.
    #[test]
    fn timestamps_are_utc_and_rfc3339_shaped() {
        assert_eq!(format_timestamp(at(0, 0)), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_timestamp(at(1_700_000_000, 123)),
            "2023-11-14T22:13:20.123Z"
        );
        // A leap day: 2024-02-29, reached through the civil-date conversion rather than hardcoded.
        assert_eq!(
            format_timestamp(at(1_709_164_800, 0)),
            "2024-02-29T00:00:00.000Z"
        );
    }

    /// AC3's format requirement, asserted literally: timestamp, level, source and code all present.
    #[test]
    fn a_line_has_every_field_the_story_asks_for() {
        let line = format_line(
            at(1_700_000_000, 5),
            Level::Error,
            Source::Ui,
            "IPC_INVALID_ARG",
            "bad argument",
        );
        assert_eq!(
            line,
            "2023-11-14T22:13:20.005Z level=ERROR source=ui code=IPC_INVALID_ARG msg=\"bad argument\"\n"
        );
    }

    /// One record per line, always. A message with newlines must not be able to forge a second
    /// record — that is the difference between a log and a paragraph.
    #[test]
    fn a_message_cannot_break_the_line_format() {
        let line = format_line(
            at(0, 0),
            Level::Warn,
            Source::Rs,
            "LOG",
            "first\nsecond \"quoted\" \\ trailing",
        );
        assert!(line.ends_with("\"\n"));
        assert_eq!(line.matches('\n').count(), 1);
        assert!(line.contains(r#"first\nsecond \"quoted\" \\ trailing"#));
    }

    #[test]
    fn levels_and_sources_use_stable_spellings() {
        assert_eq!(Level::Info.as_str(), "INFO");
        assert_eq!(Level::Warn.as_str(), "WARN");
        assert_eq!(Level::Error.as_str(), "ERROR");
        assert_eq!(Source::Rs.as_str(), "rs");
        assert_eq!(Source::Ui.as_str(), "ui");
    }

    /// The conversion must be total: `tracing` can emit DEBUG/TRACE even if the file filter drops
    /// them, and a `match` that panicked would turn a log line into a crash.
    #[test]
    fn every_tracing_level_converts() {
        assert_eq!(Level::from(tracing::Level::ERROR), Level::Error);
        assert_eq!(Level::from(tracing::Level::WARN), Level::Warn);
        assert_eq!(Level::from(tracing::Level::INFO), Level::Info);
        assert_eq!(Level::from(tracing::Level::DEBUG), Level::Info);
        assert_eq!(Level::from(tracing::Level::TRACE), Level::Info);
    }
}

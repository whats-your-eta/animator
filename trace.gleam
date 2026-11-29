//// Upload an image and turn its outline into a Fourier drawing.
////
//// The generated source carries the sampled contour in a comment. The canvas
//// reads that comment back so a saved drawing still plays as epicycles.

import gleam/float
import gleam/int
import gleam/list
import gleam/string

const points_marker = "// fourier-points: "

const duration_marker = "// fourier-duration: "

const default_duration = 160

/// Open a file picker. When the user chooses an image, on_traced is called
/// with a drawing name and the source of a draw function for that outline.
/// on_error is called if the file cannot be traced. Cancelling the picker
/// does not call either function.
@external(javascript, "./trace_ffi.mjs", "chooseAndTrace")
pub fn choose_and_trace(
  on_traced: fn(String, String) -> Nil,
  on_error: fn(String) -> Nil,
) -> Nil

/// The contour, and how many tenths of a second one full turn takes, when
/// `source` is a Fourier drawing.
pub fn series_from_source(
  source: String,
) -> Result(#(List(Float), List(Float), Int), Nil) {
  case string.split_once(source, points_marker) {
    Error(_) -> Error(Nil)
    Ok(#(_, rest)) -> {
      let line = case string.split_once(rest, "\n") {
        Ok(#(line, _)) -> line
        Error(_) -> rest
      }
      case parse_pairs(string.split(line, ";"), [], []) {
        Error(_) -> Error(Nil)
        Ok(#(xs, ys)) -> Ok(#(xs, ys, duration_from_source(source)))
      }
    }
  }
}

// The Circles slider. Ten circles is a coarse outline; 256 is enough detail
// that a sharp corner reads clearly, without keeping every one of the 1024 terms.
const circle_min = 10

const circle_max = 256

/// How many circles to keep. The slider runs from 10 to 256, and a value below
/// 10 (including the shape slider's starting 0) sits at 10. A short contour
/// cannot use more circles than it has points.
pub fn term_count(shape_slider: Int, point_count: Int) -> Int {
  let hi = circle_slider_max(point_count)
  let lo = circle_slider_min(point_count)
  case shape_slider < lo {
    True -> lo
    False ->
      case shape_slider > hi {
        True -> hi
        False -> shape_slider
      }
  }
}

/// Lowest value of the Circles slider for a contour of this length.
pub fn circle_slider_min(point_count: Int) -> Int {
  let hi = circle_slider_max(point_count)
  case hi < circle_min {
    True -> hi
    False -> circle_min
  }
}

/// Highest value of the Circles slider for a contour of this length.
pub fn circle_slider_max(point_count: Int) -> Int {
  case point_count < 1 {
    True -> 1
    False ->
      case point_count < circle_max {
        True -> point_count
        False -> circle_max
      }
  }
}

fn duration_from_source(source: String) -> Int {
  case string.split_once(source, duration_marker) {
    Error(_) -> default_duration
    Ok(#(_, rest)) -> {
      let raw = case string.split_once(rest, "\n") {
        Ok(#(line, _)) -> string.trim(line)
        Error(_) -> string.trim(rest)
      }
      case int.parse(raw) {
        Ok(n) ->
          case n > 0 {
            True -> n
            False -> default_duration
          }
        Error(_) -> default_duration
      }
    }
  }
}

fn parse_pairs(
  parts: List(String),
  xs: List(Float),
  ys: List(Float),
) -> Result(#(List(Float), List(Float)), Nil) {
  case parts {
    [] ->
      case list.length(xs) < 4 {
        True -> Error(Nil)
        False -> Ok(#(list.reverse(xs), list.reverse(ys)))
      }
    [part, ..rest] ->
      case string.split(part, ",") {
        [x_raw, y_raw] ->
          case float.parse(string.trim(x_raw)) {
            Error(_) -> parse_pairs(rest, xs, ys)
            Ok(x) ->
              case float.parse(string.trim(y_raw)) {
                Error(_) -> parse_pairs(rest, xs, ys)
                Ok(y) -> parse_pairs(rest, [x, ..xs], [y, ..ys])
              }
          }
        _ -> parse_pairs(rest, xs, ys)
      }
  }
}

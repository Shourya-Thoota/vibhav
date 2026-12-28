// Where the Settings backdrop (components/SettingsBackdrop.jsx) is drawn: only wider than 760px. At 760px and below the panel fills the
// screen, so nothing behind it is visible and drawing it would only cost battery.
export const SETTINGS_BACKDROP_WIDE_QUERY = "(min-width: 761px)";

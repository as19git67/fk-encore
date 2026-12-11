/**
 * PrimeVue's layer numbers. They must sit above `--z-fullscreen` (1200) so
 * popups, dialogs and tooltips opened from inside `FullscreenOverlay` are not
 * hidden behind the overlay. Shared by the app and Storybook, so a story
 * shows the same stacking as the app.
 */
export const PRIMEVUE_Z_INDEX = {
  modal: 1250,
  overlay: 1250,
  menu: 1250,
  tooltip: 1300,
}

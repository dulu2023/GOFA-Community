export const DEVICE_OPTIONS_KEY = 'gofa-device-options-v1';
export const DEVICE_OPTIONS_EVENT = 'gofa-device-options';
export type DeviceOptions = { reducedMotion: boolean; music: boolean; soundEffects: boolean };

const defaults: DeviceOptions = { reducedMotion: false, music: true, soundEffects: true };

export function readDeviceOptions(): DeviceOptions {
  try {
    const value = JSON.parse(localStorage.getItem(DEVICE_OPTIONS_KEY) ?? '{}');
    return {
      reducedMotion: value?.reducedMotion === true,
      music: value?.music !== false,
      soundEffects: value?.soundEffects !== false
    };
  } catch {
    return defaults;
  }
}

export function saveDeviceOptions(value: DeviceOptions): void {
  localStorage.setItem(DEVICE_OPTIONS_KEY, JSON.stringify(value));
  window.dispatchEvent(new Event(DEVICE_OPTIONS_EVENT));
}

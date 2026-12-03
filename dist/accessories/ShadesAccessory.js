"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ShadesAccessory = void 0;
const Device_1 = require("../interface/Device");
const Observer_1 = require("../Observer");
const Services_1 = require("../Services");
// HomeKit position used to show a shade sitting at its preset ("My") position.
const PRESET_POSITION = 50;
class ShadesAccessory {
    constructor(platform, accessory, bond) {
        this.platform = platform;
        this.accessory = accessory;
        const device = accessory.context.device;
        this.windowCoveringService = new Services_1.WindowCoveringService(platform, accessory);
        if (platform.config.include_toggle_state) {
            this.toggleStateService = new Services_1.ButtonService(platform, accessory, 'Toggle State', 'ToggleState');
        }
        else {
            this.removeService('Toggle State');
        }
        if (Device_1.Device.MShasPreset(device)) {
            this.presetService = new Services_1.ButtonService(platform, accessory, 'Preset', 'Preset');
        }
        this.observe(bond);
    }
    updateState(state) {
        if (this.windowCoveringService) {
            // If position is available, use it, otherwise fall back to open state
            if (state.position !== undefined) {
                const device = this.accessory.context.device;
                // Determine if we should invert position values based on device subtype
                // Awnings use 0=closed, 100=open (same as HomeKit), so no inversion needed
                // Other shades use 0=open, 100=closed (opposite of HomeKit), so inversion is needed
                const shouldInvert = !Device_1.Device.MSisAwning(device);
                const homekitPosition = shouldInvert ? 100 - state.position : state.position;
                this.windowCoveringService.currentPosition.updateValue(homekitPosition);
                this.windowCoveringService.targetPosition.updateValue(homekitPosition);
            }
            else {
                // After a preset (or a Somfy "My", which also stops the shade), Bond only knows
                // the shade isn't closed and reports open=1. Keep showing the preset position so
                // HomeKit can still send both Open and Close (#200, #262).
                if (state.open === 0) {
                    this.atPreset = false;
                }
                const position = this.atPreset ? PRESET_POSITION : (state.open === 1 ? 100 : 0);
                this.setPositions(position);
            }
        }
    }
    // Persisted in the accessory context so it survives a Homebridge restart.
    get atPreset() {
        return this.accessory.context.shadeAtPreset === true;
    }
    set atPreset(value) {
        this.accessory.context.shadeAtPreset = value;
    }
    setPositions(position) {
        this.windowCoveringService.currentPosition.updateValue(position);
        this.windowCoveringService.targetPosition.updateValue(position);
    }
    observe(bond) {
        const device = this.accessory.context.device;
        this.observeWindowCovering(bond, device);
        this.observePreset(bond, device);
        this.observeToggleState(bond, device);
    }
    observeWindowCovering(bond, device) {
        if (!Device_1.Device.MScanOpenClose(device)) {
            this.platform.error(this.accessory, 'ShadesAccessory requires ToggleOpen or Open/Close actions.');
            return;
        }
        // Set initial state
        bond.api.getState(device.id).then(state => {
            this.updateState(state);
        });
        const props = {
            minValue: 0,
            maxValue: 100,
            // Preset shades get a continuous slider: the Home app only snaps to 0/100 for any
            // larger step, and any partial position is sent as Preset.
            minStep: Device_1.Device.MShasPosition(device) || Device_1.Device.MSusesPresetPosition(device) ? 1 : 100,
        };
        this.windowCoveringService.targetPosition.setProps(props);
        Observer_1.Observer.set(this.windowCoveringService.targetPosition, async (value) => {
            if (Device_1.Device.MShasPosition(device)) {
                // Determine if we should invert position values based on device subtype
                // Awnings use 0=closed, 100=open (same as HomeKit), so no inversion needed
                // Other shades use 0=open, 100=closed (opposite of HomeKit), so inversion is needed
                const shouldInvert = !Device_1.Device.MSisAwning(device);
                const bondPosition = shouldInvert ? 100 - value : value;
                await bond.api.setPosition(device, bondPosition)
                    .then(() => {
                    this.platform.debug(this.accessory, `Set position: ${bondPosition} (HomeKit: ${value})`);
                })
                    .catch((error) => {
                    this.platform.error(this.accessory, `Error setting position: ${error}`);
                });
            }
            else {
                await this.moveWithoutPosition(bond, device, value);
            }
        });
    }
    // Shades without SetPosition: 0 = Close, 100 = Open, and (when the shade has a
    // preset) anything in between = Preset, shown as 50%. Such a shade can't stop at an
    // arbitrary point, so "partly open" means its preset ("My") position.
    async moveWithoutPosition(bond, device, value) {
        this.cancelPendingPreset();
        if (value > 0 && value < 100 && Device_1.Device.MSusesPresetPosition(device)) {
            this.pendingPreset = setTimeout(() => {
                this.pendingPreset = undefined;
                this.sendPreset(bond, device);
            }, ShadesAccessory.presetSettleMs);
            return;
        }
        let promise;
        let description;
        if (Device_1.Device.MShasOpenClose(device)) {
            // Prefer discrete Open/Close: ToggleOpen goes by Bond's tracked state, which is
            // wrong after a preset/stop, so it can move the shade the opposite way.
            promise = value === 100 ? bond.api.open(device) : bond.api.close(device);
            description = value === 100 ? 'Opened' : 'Closed';
        }
        else {
            // Toggle-only shades have no discrete Open/Close signals.
            promise = bond.api.toggleOpen(device);
            description = `Toggled open: ${value}`;
        }
        // Set before sending: Bond's push update can arrive before the HTTP response.
        this.atPreset = false;
        await promise
            .then(() => {
            // Bond doesn't push an update when its state doesn't change (e.g. Open while
            // it already believes the shade is open), so settle HomeKit here.
            this.setPositions(value);
            this.platform.debug(this.accessory, description);
        })
            .catch((error) => {
            this.platform.error(this.accessory, `Error moving shade: ${error}`);
        });
    }
    cancelPendingPreset() {
        if (this.pendingPreset) {
            clearTimeout(this.pendingPreset);
            this.pendingPreset = undefined;
        }
    }
    async sendPreset(bond, device) {
        // Already there: sending "My" again would stop a Somfy shade if it's still moving.
        if (this.atPreset) {
            this.setPositions(PRESET_POSITION);
            return;
        }
        this.atPreset = true;
        await bond.api.preset(device)
            .then(() => {
            this.setPositions(PRESET_POSITION);
            this.platform.debug(this.accessory, 'Executed shade preset');
        })
            .catch((error) => {
            this.platform.error(this.accessory, `Error executing preset: ${error}`);
        });
    }
    observePreset(bond, device) {
        if (!this.presetService) {
            return;
        }
        Observer_1.Observer.set(this.presetService.on, async () => {
            this.cancelPendingPreset();
            if (Device_1.Device.MSusesPresetPosition(device)) {
                this.atPreset = true;
            }
            await bond.api.preset(device)
                .then(() => {
                if (Device_1.Device.MSusesPresetPosition(device)) {
                    this.setPositions(PRESET_POSITION);
                }
                this.platform.debug(this.accessory, 'Executed shade preset');
            })
                .catch((error) => {
                this.platform.error(this.accessory, `Error executing preset: ${error}`);
            });
        }, { resetToFalse: true });
    }
    observeToggleState(bond, device) {
        if (!this.toggleStateService) {
            return;
        }
        Observer_1.Observer.set(this.toggleStateService.on, async () => {
            this.atPreset = false;
            await bond.api.toggleState(device, 'open')
                .then(() => {
                this.platform.debug(this.accessory, `${device.name} open state toggled`);
            })
                .catch((error) => {
                this.platform.error(this.accessory, `Error toggling open state: ${error}`);
            });
        }, { resetToFalse: true });
    }
    removeService(serviceName) {
        const service = this.accessory.getService(serviceName);
        if (service) {
            this.accessory.removeService(service);
        }
    }
}
exports.ShadesAccessory = ShadesAccessory;
// The Home app streams in-between values while the slider is dragged. Wait this long
// after the last one before sending Preset, so a drag sends at most one command
// (on Somfy, "My" while the shade is moving means stop).
ShadesAccessory.presetSettleMs = 1500;

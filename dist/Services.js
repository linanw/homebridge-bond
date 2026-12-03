"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FlameService = exports.WindowCoveringService = exports.ButtonService = exports.SwitchService = exports.LightbulbService = exports.FanService = exports.ImplicitPowerOn = void 0;
exports.setDefaultConfiguredName = setDefaultConfiguredName;
const Device_1 = require("./interface/Device");
const Observer_1 = require("./Observer");
// iOS 16+ only shows a service's Name for the accessory's primary service;
// other services fall back to generic labels ("Switch", "Switch 2", ...)
// unless ConfiguredName is set.
//
// Service names are prefixed with the accessory name (e.g. "Living Room Fan Up
// Light") because removal code looks services up by that name, but the prefix is
// redundant in the Home app, which shows these inside the accessory. So the
// ConfiguredName drops it ("Up Light"). A service named exactly after the
// accessory keeps the full name.
//
// Only set it when empty, or when it still holds the old unshortened default, so a
// name the user chose in the Home app (persisted in the accessory cache) is kept.
function setDefaultConfiguredName(platform, accessory, service, name) {
    const prefix = `${accessory.displayName} `;
    const shortName = name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
    const configuredName = platform.Characteristic.ConfiguredName;
    if (!service.testCharacteristic(configuredName)) {
        service.addOptionalCharacteristic(configuredName);
    }
    const characteristic = service.getCharacteristic(configuredName);
    if (!characteristic.value || characteristic.value === name) {
        characteristic.updateValue(shortName);
    }
}
// Some Bond actions (SetFlame, SetSpeed) turn the device on by themselves.
// HomeKit often sends On together with the level (dragging a slider up from off),
// and HAP runs both write handlers concurrently. Following the level write with a
// separate "turn on" is redundant at best, and on devices whose "on" command is
// really an RF toggle it switches the device straight back off. The power handler
// calls wasJustTurnedOn() to skip its own command in that case.
class ImplicitPowerOn {
    constructor() {
        this.lastWriteAt = 0;
    }
    markLevelWrite() {
        this.lastWriteAt = Date.now();
    }
    async wasJustTurnedOn() {
        await new Promise(resolve => setTimeout(resolve, ImplicitPowerOn.settleMs));
        return Date.now() - this.lastWriteAt < ImplicitPowerOn.windowMs;
    }
}
exports.ImplicitPowerOn = ImplicitPowerOn;
// How long to wait for a concurrent level write from the same HomeKit request,
// and how recent a level write must be to count.
ImplicitPowerOn.settleMs = 100;
ImplicitPowerOn.windowMs = 1000;
class FanService {
    constructor(platform, accessory) {
        let service = accessory.getService(platform.Service.Fan);
        const device = accessory.context.device;
        if (service === undefined) {
            service = accessory.addService(platform.Service.Fan, accessory.displayName);
        }
        this.on = service.getCharacteristic(platform.Characteristic.On);
        if (Device_1.Device.canSetSpeed(device)) {
            this.rotationSpeed = service.getCharacteristic(platform.Characteristic.RotationSpeed);
        }
        if (Device_1.Device.hasReverseSwitch(device)) {
            this.rotationDirection = service.getCharacteristic(platform.Characteristic.RotationDirection);
        }
    }
}
exports.FanService = FanService;
class LightbulbService {
    constructor(platform, accessory, name, subType) {
        let service = accessory.getService(platform.Service.Lightbulb);
        const device = accessory.context.device;
        if (subType) {
            service = accessory.getServiceById(platform.Service.Lightbulb, subType);
        }
        if (service === undefined) {
            service = accessory.addService(platform.Service.Lightbulb, name, subType);
        }
        setDefaultConfiguredName(platform, accessory, service, name);
        this.on = service.getCharacteristic(platform.Characteristic.On);
        const brightness = service.getCharacteristic(platform.Characteristic.Brightness);
        if (Device_1.Device.LThasBrightness(device)) {
            this.brightness = brightness;
        }
        else {
            // Fixing bug from 3.1.0 where brightness was added to lights unintentionally
            service.removeCharacteristic(brightness);
        }
        this.subType = subType;
    }
    updateState(state) {
        if (this.subType === 'UpLight') {
            this.on.updateValue(state.up_light === 1 && state.light === 1);
        }
        else if (this.subType === 'DownLight') {
            this.on.updateValue(state.down_light === 1 && state.light === 1);
        }
        else {
            this.on.updateValue(state.light === 1);
        }
        if (this.brightness && state.brightness) {
            this.brightness.updateValue(state.brightness);
        }
    }
    observe(platform, bond, accessory) {
        const device = accessory.context.device;
        this.observeLight(platform, bond, device, accessory);
        this.observeLightBrightness(platform, bond, device, accessory);
    }
    observeLight(platform, bond, device, accessory) {
        Observer_1.Observer.set(this.on, async (value) => {
            const subtype = this.subType;
            let field = Device_1.Device.LightField.Light;
            if (subtype === 'UpLight') {
                field = Device_1.Device.LightField.UpLight;
            }
            else if (subtype === 'DownLight') {
                field = Device_1.Device.LightField.DownLight;
            }
            await bond.api.setLight(device, field, value)
                .then(() => {
                platform.debug(accessory, `Set light power: ${value}`);
            })
                .catch((error) => {
                platform.error(accessory, `Error setting light power: ${error}`);
            });
        });
    }
    observeLightBrightness(platform, bond, device, accessory) {
        if (!this.brightness) {
            return;
        }
        Observer_1.Observer.set(this.brightness, async (value) => {
            if (value === 0) {
                // Value of 0 is the same as turning the light off.
                // Ignore and return.
                return;
            }
            await bond.api.setBrightness(device, value)
                .then(() => {
                platform.debug(accessory, `Set light brightness: ${value}`);
            })
                .catch((error) => {
                platform.error(accessory, `Error setting light brightness: ${error}`);
            });
        });
    }
}
exports.LightbulbService = LightbulbService;
class SwitchService {
    constructor(platform, accessory, name, subType) {
        // Check for service by subtype
        let service = accessory.getServiceById(platform.Service.Switch, subType);
        if (service === undefined) {
            service = accessory.addService(platform.Service.Switch, name, subType);
        }
        // Set the subtype if not defined
        if (service.subtype === undefined) {
            service.subtype = subType;
        }
        setDefaultConfiguredName(platform, accessory, service, name);
        this.on = service.getCharacteristic(platform.Characteristic.On);
        this.subType = subType;
    }
}
exports.SwitchService = SwitchService;
// ButtonService is a switch that resets itself after 500ms. This provides a
// button like experience that isn't available in homebridge.
class ButtonService {
    constructor(platform, accessory, name, subType) {
        // Check for service by subtype
        let service = accessory.getServiceById(platform.Service.Switch, subType);
        if (service === undefined) {
            service = accessory.addService(platform.Service.Switch, name, subType);
        }
        // Set the subtype if not defined
        if (service.subtype === undefined) {
            service.subtype = subType;
        }
        setDefaultConfiguredName(platform, accessory, service, name);
        this.on = service.getCharacteristic(platform.Characteristic.On);
        this.on.setValue(false);
        this.subType = subType;
    }
}
exports.ButtonService = ButtonService;
class WindowCoveringService {
    constructor(platform, accessory) {
        let service = accessory.getService(platform.Service.WindowCovering);
        if (service === undefined) {
            service = accessory.addService(platform.Service.WindowCovering, accessory.displayName);
        }
        this.currentPosition = service.getCharacteristic(platform.Characteristic.CurrentPosition);
        this.targetPosition = service.getCharacteristic(platform.Characteristic.TargetPosition);
        this.positionState = service.getCharacteristic(platform.Characteristic.PositionState);
    }
}
exports.WindowCoveringService = WindowCoveringService;
class FlameService {
    constructor(platform, accessory, name, subType) {
        this.flameWrites = new ImplicitPowerOn();
        const device = accessory.context.device;
        let service;
        // If the device has a flame, treat it as a Lightbulb
        if (Device_1.Device.FPhasFlame(device)) {
            service = accessory.getService(platform.Service.Lightbulb);
            if (subType) {
                service = accessory.getServiceById(platform.Service.Lightbulb, subType);
            }
            if (service === undefined) {
                service = accessory.addService(platform.Service.Lightbulb, name, subType);
            }
            const flame = service.getCharacteristic(platform.Characteristic.Brightness);
            this.flame = flame;
        }
        else {
            // Otherwise, treat it as a Switch
            service = accessory.getService(platform.Service.Switch);
            if (subType) {
                service = accessory.getServiceById(platform.Service.Switch, subType);
            }
            if (service === undefined) {
                service = accessory.addService(platform.Service.Switch, name, subType);
            }
        }
        setDefaultConfiguredName(platform, accessory, service, name);
        this.on = service.getCharacteristic(platform.Characteristic.On);
    }
    updateState(state) {
        if (state.power !== undefined) {
            this.on.updateValue(state.power === 1);
        }
        if (this.flame && state.flame !== undefined) {
            this.flame.updateValue(state.flame);
        }
    }
    observe(platform, bond, accessory) {
        const device = accessory.context.device;
        this.observePower(platform, bond, device, accessory);
        this.observeFlame(platform, bond, device, accessory);
    }
    observePower(platform, bond, device, accessory) {
        Observer_1.Observer.set(this.on, async (value) => {
            // Prefer explicit TurnOn/TurnOff. TogglePower flips whatever the fireplace is
            // actually doing, so it inverts the controls once Bond's state drifts.
            let promise;
            if (Device_1.Device.hasOffOn(device)) {
                promise = bond.api.setPower(device, value);
            }
            else if (value === true && this.flame) {
                promise = this.turnOnWithFlame(bond, device);
            }
            else {
                promise = bond.api.togglePower(device);
            }
            await promise
                .then(() => {
                platform.debug(accessory, `Set flame power: ${value}`);
            })
                .catch((error) => {
                platform.error(accessory, `Error setting flame power: ${error}`);
            });
        });
    }
    observeFlame(platform, bond, device, accessory) {
        if (!this.flame) {
            return;
        }
        Observer_1.Observer.set(this.flame, async (value) => {
            if (value === 0) {
                // Value of 0 is the same as turning the flame off.
                // Ignore and return.
                return;
            }
            this.flameWrites.markLevelWrite();
            await bond.api.setFlame(device, value)
                .then(() => {
                platform.debug(accessory, `Set flame brightness: ${value}`);
            })
                .catch((error) => {
                platform.error(accessory, `Error setting flame brightness: ${error}`);
            });
        });
    }
    // For toggle-only fireplaces, turn on with SetFlame instead of TogglePower.
    // SetFlame always powers the fireplace on, so it can't flip it back off.
    async turnOnWithFlame(bond, device) {
        var _a, _b;
        if (await this.flameWrites.wasJustTurnedOn()) {
            return;
        }
        const lastFlame = Number((_b = (_a = this.flame) === null || _a === void 0 ? void 0 : _a.value) !== null && _b !== void 0 ? _b : 0);
        const flame = lastFlame > 0 ? lastFlame : FlameService.defaultFlame;
        await bond.api.setFlame(device, flame);
    }
}
exports.FlameService = FlameService;
// Flame level used to turn on when the last known level is 0 / unknown.
FlameService.defaultFlame = 50;

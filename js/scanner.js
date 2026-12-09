// js/scanner.js
export class DualScanner {
  constructor(onScanCallback) {
    this.onScan = onScanCallback;
    this.html5QrCode = null;
    this.isCameraRunning = false;
    this.lastScannedCode = null;
    this.lastScanTime = 0;

    this.usbBuffer = "";
    this.lastKeyTime = 0;
    this.handleKeyDown = this.handleKeyDown.bind(this);
  }

  enableUsbScanner() {
    window.addEventListener("keydown", this.handleKeyDown);
  }

  disableUsbScanner() {
    window.removeEventListener("keydown", this.handleKeyDown);
  }

  handleKeyDown(e) {
    const tag = e.target.tagName.toLowerCase();
    // Permitir pistolear de nuevo si estamos en cantidad o si el pistoleo directo está activo
    const esInputCantidad = e.target.id === "mov-cantidad";
    const esInputBusqueda = e.target.id === "input-buscar-nombre";

    if (
      (tag === "input" || tag === "textarea" || tag === "select") &&
      !esInputCantidad &&
      !(esInputBusqueda && window.__pistoleoDirectoActivo)
    ) {
      return;
    }

    const now = Date.now();
    if (now - this.lastKeyTime > 80) {
      this.usbBuffer = "";
    }
    this.lastKeyTime = now;

    if (e.key === "Enter") {
      if (this.usbBuffer.length >= 3) {
        e.preventDefault();
        const code = this.usbBuffer.trim();
        this.usbBuffer = "";
        this.triggerSuccess(code, "USB");
      } else {
        this.usbBuffer = "";
      }
    } else if (e.key.length === 1) {
      if ((esInputCantidad || esInputBusqueda) && this.usbBuffer.length > 0) {
        e.preventDefault();
      }
      this.usbBuffer += e.key;
    }
  }

  async startCamera(elementId = "reader") {
    if (this.isCameraRunning) return;

    const container = document.getElementById(elementId);
    if (!container) return;

    try {
      this.html5QrCode = new Html5Qrcode(elementId);
      const config = {
        fps: 15,
        qrbox: { width: 260, height: 140 },
        aspectRatio: 1.777778,
      };

      await this.html5QrCode.start(
        { facingMode: "environment" },
        config,
        (decodedText) => {
          this.handleCameraDetection(decodedText);
        },
        () => {},
      );

      this.isCameraRunning = true;
    } catch (err) {
      console.error("No se pudo iniciar la cámara:", err);
      throw new Error(
        "Permiso de cámara denegado o dispositivo sin cámara trasera.",
      );
    }
  }

  async stopCamera() {
    if (this.html5QrCode && this.isCameraRunning) {
      try {
        await this.html5QrCode.stop();
        this.html5QrCode.clear();
      } catch (err) {
        console.warn("Error al detener cámara:", err);
      } finally {
        this.isCameraRunning = false;
        this.lastScannedCode = null;
      }
    }
  }

  handleCameraDetection(code) {
    const now = Date.now();
    const limpio = String(code || "").trim();
    if (!limpio) return;
    if (limpio === this.lastScannedCode && now - this.lastScanTime < 2200) {
      return;
    }

    this.lastScannedCode = limpio;
    this.lastScanTime = now;
    this.triggerSuccess(limpio, "CAMARA");
  }

  triggerSuccess(code, source) {
    if (navigator.vibrate) {
      navigator.vibrate(100);
    }

    this.playBeep();

    if (typeof this.onScan === "function") {
      this.onScan(code, source);
    }
  }

  playBeep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1050, ctx.currentTime);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch (_) {}
  }
}
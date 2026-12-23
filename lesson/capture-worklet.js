// Mic capture: posts raw Float32 blocks to the page while recording. Nothing is stored or sent anywhere.
class KxCapture extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = (e) => { this.on = !!e.data; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (this.on && ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('kx-capture', KxCapture);

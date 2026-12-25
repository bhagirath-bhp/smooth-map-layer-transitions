// Playback position, measured in frames and allowed to be fractional.
export class Player extends EventTarget {
  constructor({ count, framesPerSecond }) {
    super();
    this.count = count;
    this.fps = framesPerSecond;
    this.speed = 1;
    this.loop = true;
    this.time = 0;
    this.playing = false;
  }
  get last() { return this.count - 1; }

  play() {
    if (this.playing) return;
    this.playing = true;
    let before = performance.now(), rest = 0;
    const run = (now) => {
      if (!this.playing) return;
      const dt = Math.min(0.25, Math.max(0, (now - before) / 1000));
      before = now;
      const step = dt * this.fps * this.speed;
      if (this.time < this.last) this.set(this.time + step);
      else if ((rest += step) >= 1) { rest = 0; this.set(0); } // rest one frame on the last frame, then start over
      requestAnimationFrame(run);
    };
    requestAnimationFrame(run);
    this.dispatchEvent(new Event('state'));
  }
  pause() {
    this.playing = false;
    this.dispatchEvent(new Event('state'));
  }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  step(by) {
    this.pause();
    this.set(by > 0 ? Math.floor(this.time + 1e-6) + by : Math.ceil(this.time - 1e-6) + by);
  }
  set(t) {
    this.time = Math.min(this.last, Math.max(0, t));
    this.dispatchEvent(new Event('time'));
  }
}

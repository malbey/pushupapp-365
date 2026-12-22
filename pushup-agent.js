export class PushupAgent {
  constructor(modelUrl = "./models/pushup_agent.json") {
    this.modelUrl = modelUrl;
    this.model = null;
    this.skp = null;
    this.ema = null;
    this.smoothPhase = null;
    this.state = "up";
    this.count = 0;
    this.downT = -99;
    this.lastRepT = -99;
  }

  async load() {
    const res = await fetch(this.modelUrl);
    if (!res.ok) throw new Error(`Failed to load ${this.modelUrl}: ${res.status}`);
    this.model = await res.json();
  }

  reset() {
    this.skp = null;
    this.ema = null;
    this.smoothPhase = null;
    this.state = "up";
    this.count = 0;
    this.downT = -99;
    this.lastRepT = -99;
  }

  _dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  _cosAng(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y;
    const v2x = c.x - b.x, v2y = c.y - b.y;
    const n = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    if (n < 1e-6) return 1.0;
    return Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / n));
  }

  _frameFeat(kp, cf) {
    const wmid = (i, j) => {
      const c1 = cf[i] > 0.15 ? cf[i] : 0;
      const c2 = cf[j] > 0.15 ? cf[j] : 0;
      if (c1 + c2 === 0) return { x: 0.5 * (kp[i].x + kp[j].x), y: 0.5 * (kp[i].y + kp[j].y) };
      return { x: (c1 * kp[i].x + c2 * kp[j].x) / (c1 + c2), y: (c1 * kp[i].y + c2 * kp[j].y) / (c1 + c2) };
    };
    const ms = wmid(5, 6), mh = wmid(11, 12), mw = wmid(9, 10), me = wmid(7, 8);
    const scale = Math.max(this._dist(kp[5], kp[6]), this._dist(ms, mh), 0.05);
    return [
      (mw.x - ms.x) / scale, (mw.y - ms.y) / scale,
      (me.x - ms.x) / scale, (me.y - ms.y) / scale,
      (mh.x - ms.x) / scale, (mh.y - ms.y) / scale,
      (kp[0].x - ms.x) / scale, (kp[0].y - ms.y) / scale,
      this._dist(mw, ms) / scale,
      this._dist(me, ms) / scale,
      this._dist(kp[9], kp[5]) / scale,
      this._dist(kp[10], kp[6]) / scale,
      this._dist(kp[5], kp[6]) / scale,
      this._dist(kp[9], kp[10]) / scale,
      this._dist(kp[7], kp[8]) / scale,
      this._cosAng(kp[5], kp[7], kp[9]),
      this._cosAng(kp[6], kp[8], kp[10]),
    ];
  }

  _predictPhase(xRaw) {
    const { mu, sd, W1, b1, W2, b2, W3, b3 } = this.model;
    const x = xRaw.map((v, i) => (v - mu[i]) / sd[i]);
    const h1 = b1.map((b, j) => {
      let s = b;
      for (let i = 0; i < x.length; i++) s += x[i] * W1[i][j];
      return s > 0 ? s : 0;
    });
    const h2 = b2.map((b, j) => {
      let s = b;
      for (let i = 0; i < h1.length; i++) s += h1[i] * W2[i][j];
      return s > 0 ? s : 0;
    });
    let z = b3[0];
    for (let i = 0; i < h2.length; i++) z += h2[i] * W3[i][0];
    return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  }

  /**
   * keypoints: MoveNet-17 array [{x, y, score}, ...] normalized to 0..1
   * tSec: timestamp in seconds (performance.now() / 1000)
   */
  update(keypoints, tSec) {
    if (!this.model || keypoints.length < 13) return { count: this.count, phase: 0, state: this.state };
    const cf = keypoints.map((p) => p.score ?? 0);
    if (Math.max(cf[5], cf[6]) < 0.25 || Math.max(cf[9], cf[10]) < 0.25) {
      return { count: this.count, phase: this.smoothPhase ?? 0, state: this.state };
    }

    if (!this.skp) {
      this.skp = keypoints.map((p) => ({ x: p.x, y: p.y }));
    } else {
      for (let i = 0; i < 17; i++) {
        if (cf[i] >= 0.25) {
          const a = 0.35 * Math.min(cf[i] / 0.8, 1.0);
          this.skp[i].x = a * keypoints[i].x + (1 - a) * this.skp[i].x;
          this.skp[i].y = a * keypoints[i].y + (1 - a) * this.skp[i].y;
        }
      }
    }

    const f = this._frameFeat(this.skp, cf);
    this.ema = this.ema ? f.map((v, i) => 0.94 * this.ema[i] + 0.06 * v) : [...f];
    const xRaw = [...f, ...f.map((v, i) => v - this.ema[i])];
    const pred = this._predictPhase(xRaw);
    this.smoothPhase = this.smoothPhase === null ? pred : 0.28 * pred + 0.72 * this.smoothPhase;

    if (this.state === "up" && this.smoothPhase > 0.62) {
      this.state = "down";
      this.downT = tSec;
    } else if (
      this.state === "down" &&
      this.smoothPhase < 0.35 &&
      tSec - this.downT >= 0.15 &&
      tSec - this.lastRepT >= 0.52
    ) {
      this.state = "up";
      this.count += 1;
      this.lastRepT = tSec;
    }
    return { count: this.count, phase: this.smoothPhase, state: this.state };
  }
}

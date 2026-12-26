// cm11_audio.js — 純 Web Audio API 程式化戰車音效合成模組（零外部音檔）

export class CM11AudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.isMuted = false;

    // 引擎聲相關節點
    this.engineOsc1 = null;
    this.engineOsc2 = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.isEngineRunning = false;

    // 預先產生 3 秒白噪音緩衝區（供砲擊、爆炸、退殼氣壓聲共用）
    this.noiseBuffer = null;
  }

  // 必須在使用者首次點擊或按鍵時呼叫以解鎖瀏覽器 AudioContext
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.75;
    this.masterGain.connect(this.ctx.destination);

    // 建立白噪音緩衝區
    const sampleRate = this.ctx.sampleRate;
    const length = sampleRate * 3;
    this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    this._setupEngine();
  }

  // 1. AVDS-1790 氣冷柴油引擎持續聲（依車速動態調整轉速音頻）
  _setupEngine() {
    if (!this.ctx || this.isEngineRunning) return;

    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc2 = this.ctx.createOscillator();
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineGain = this.ctx.createGain();

    // 雙鋸齒波模擬多缸柴油引擎低頻脈動
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc2.type = 'triangle';
    this.engineOsc1.frequency.value = 34; // 怠速基頻
    this.engineOsc2.frequency.value = 68; // 二次諧波

    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 110;
    this.engineFilter.Q.value = 3.0;

    this.engineGain.gain.value = 0.14;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOsc1.start();
    this.engineOsc2.start();
    this.isEngineRunning = true;
  }

  // 每幀更新車速（km/h），動態調變引擎聲浪
  updateEngineSpeed(speedKmh) {
    if (!this.ctx || !this.isEngineRunning) return;
    const absSpeed = Math.abs(speedKmh);
    const ratio = Math.min(absSpeed / 45, 1.0); // 0 ~ 1 負載比例
    const now = this.ctx.currentTime;

    this.engineOsc1.frequency.setTargetAtTime(34 + ratio * 38, now, 0.15);
    this.engineOsc2.frequency.setTargetAtTime(68 + ratio * 76, now, 0.15);
    this.engineFilter.frequency.setTargetAtTime(110 + ratio * 190, now, 0.15);
    this.engineGain.gain.setTargetAtTime(0.13 + ratio * 0.12, now, 0.15);
  }

  // 2. 105mm M68A1 主砲射擊巨響 + 砲閂後座退殼 + 裝填閉鎖聲
  playMainGunFire() {
    this.init();
    const now = this.ctx.currentTime;

    // (A) 超低頻砲口衝擊波（Sub-bass Punch）
    const subOsc = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(140, now);
    subOsc.frequency.exponentialRampToValueAtTime(22, now + 0.45);

    subGain.gain.setValueAtTime(1.0, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    subOsc.connect(subGain);
    subGain.connect(this.masterGain);
    subOsc.start(now);
    subOsc.stop(now + 0.6);

    // (B) 火藥爆轟與靶場迴響（低通濾波白噪音）
    const blastNoise = this.ctx.createBufferSource();
    blastNoise.buffer = this.noiseBuffer;

    const blastFilter = this.ctx.createBiquadFilter();
    blastFilter.type = 'lowpass';
    blastFilter.frequency.setValueAtTime(1600, now);
    blastFilter.frequency.exponentialRampToValueAtTime(160, now + 1.4);

    const blastGain = this.ctx.createGain();
    blastGain.gain.setValueAtTime(0.95, now);
    blastGain.gain.exponentialRampToValueAtTime(0.001, now + 1.6);

    blastNoise.connect(blastFilter);
    blastFilter.connect(blastGain);
    blastGain.connect(this.masterGain);
    blastNoise.start(now);
    blastNoise.stop(now + 1.7);

    // (C) 射擊後 0.45 秒：砲閂自動開啟與空彈殼掉落金屬聲
    this._playMetallicClank(now + 0.45, 520, 0.22, 0.25);
    this._playMetallicClank(now + 0.68, 880, 0.14, 0.18);

    // (D) 射擊後 5.6 秒：新砲彈推入與砲閂「鏗」一聲閉鎖（READY 提示）
    this._playMetallicClank(now + 5.6, 410, 0.25, 0.22);
    this._playMetallicClank(now + 5.85, 690, 0.30, 0.28);
  }

  // 金屬撞擊聲輔助函式
  _playMetallicClank(startTime, freq, duration, volume) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, startTime);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.65, startTime + duration);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq * 1.5;
    filter.Q.value = 5.0;

    gain.gain.setValueAtTime(volume, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  // 3. 雷射測距儀高頻提示音（嗶聲）
  playLaserBeep() {
    this.init();
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1850, now);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  // 4. 遠方目標命中爆炸聲
  playTargetExplosion() {
    this.init();
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(650, now);
    filter.frequency.exponentialRampToValueAtTime(85, now + 1.2);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.65, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.3);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 1.4);
  }

  // 靜音切換（可綁定 M 鍵）
  toggleMute() {
    this.init();
    this.isMuted = !this.isMuted;
    this.masterGain.gain.value = this.isMuted ? 0 : 0.75;
    return this.isMuted;
  }
}
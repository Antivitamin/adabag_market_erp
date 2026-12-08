/* Adabağ scanner: crop before decoding, leaving MobileScanner camera ownership intact. */
(function (root) {
  'use strict';
  let active = null, timer = null, originalDecode = null, originalDraw = null, proto = null;
  function crop(video, frame) {
    const box = video.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !box.width || !box.height) return null;
    const scale = Math.max(box.width / vw, box.height / vh);
    const left = box.left - (vw * scale - box.width) / 2;
    const top = box.top - (vh * scale - box.height) / 2;
    const x = Math.max(0, Math.floor((frame.left - left) / scale));
    const y = Math.max(0, Math.floor((frame.top - top) / scale));
    const right = Math.min(vw, Math.ceil((frame.left + frame.width - left) / scale));
    const bottom = Math.min(vh, Math.ceil((frame.top + frame.height - top) / scale));
    return right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null;
  }
  function install() {
    if (proto || !active || !root.ZXing || !root.ZXing.BrowserCodeReader) return;
    proto = root.ZXing.BrowserCodeReader.prototype;
    originalDecode = proto.decode; originalDraw = proto.drawFrameOnCanvas;
    proto.decode = function (video) {
      const isVideo = root.HTMLVideoElement && video instanceof root.HTMLVideoElement;
      const area = active && isVideo ? crop(video, active.frame) : null;
      if (!area) return originalDecode.call(this, video);
      active.video = video;
      const canvas = this.getCaptureCanvas(video);
      if (canvas.width !== area.width || canvas.height !== area.height) {
        canvas.width = area.width; canvas.height = area.height;
        this._grayscaleBuffer = undefined;
      }
      this.__adabagCrop = area;
      try {
        const result = originalDecode.call(this, video);
        // MobileScanner checks result positions against the full camera texture.
        const points = result.getResultPoints();
        if (points) {
          const translated = points.map(p => p == null ? p :
            new root.ZXing.ResultPoint(p.getX() + area.x, p.getY() + area.y));
          result.resultPoints = translated;
          result.getResultPoints = () => translated;
        }
        return result;
      } finally { delete this.__adabagCrop; }
    };
    proto.drawFrameOnCanvas = function (video, options, context) {
      const a = this.__adabagCrop;
      if (!a) return originalDraw.call(this, video, options, context);
      (context || this.captureCanvasContext).drawImage(video,
        a.x, a.y, a.width, a.height, 0, 0, a.width, a.height);
    };
  }
  function track(owner) {
    if (!active || active.owner !== owner) return null;
    return active.video?.srcObject?.getVideoTracks().find(t => t.readyState === 'live') || null;
  }
  function status(owner) {
    const t = track(owner), caps = t?.getCapabilities?.() || {}, settings = t?.getSettings?.() || {};
    return {ready: !!proto, torchAvailable: caps.torch === true,
      torchOn: typeof settings.torch === 'boolean' ? settings.torch :
        (active?.owner === owner && active.torchOn === true),
      focusAvailable: !!caps.focusMode?.some(m => m === 'continuous' || m === 'single-shot')};
  }
  root.AdabagCamera = {
    configure(owner, frame) {
      if (!active || active.owner !== owner) active = {owner, frame, video: null, torchOn: false};
      else active.frame = frame;
      install();
      if (!timer) timer = root.setInterval(install, 100);
    },
    status,
    async toggleTorch(owner) {
      const t = track(owner);
      if (!t || !status(owner).torchAvailable) throw new Error('Fener desteklenmiyor');
      const on = !status(owner).torchOn;
      await t.applyConstraints({advanced: [{torch: on}]});
      if (active?.owner === owner) active.torchOn = on;
      return status(owner);
    },
    async focus(owner) {
      const t = track(owner), modes = t?.getCapabilities?.().focusMode || [];
      if (!t || !modes.length) throw new Error('Odaklama desteklenmiyor');
      const mode = modes.includes('continuous') ? 'continuous' :
        modes.includes('single-shot') ? 'single-shot' : null;
      if (!mode) throw new Error('Otomatik odaklama desteklenmiyor');
      const area = crop(active.video, active.frame);
      const settings = {focusMode: mode};
      if (area) settings.pointsOfInterest = [{x: (area.x + area.width / 2) / active.video.videoWidth,
        y: (area.y + area.height / 2) / active.video.videoHeight}];
      await t.applyConstraints({advanced: [settings]});
    },
    release(owner) {
      if (!active || active.owner !== owner) return;
      active = null;
      if (timer) root.clearInterval(timer);
      timer = null;
      if (proto) {proto.decode = originalDecode; proto.drawFrameOnCanvas = originalDraw;}
      proto = null; originalDecode = null; originalDraw = null;
    },
    // Pure geometry exposed for regression checks; no camera data leaves the device.
    crop
  };
})(globalThis);

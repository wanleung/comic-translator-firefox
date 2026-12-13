(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  function leftRotate(value, bits) {
    return ((value << bits) | (value >>> (32 - bits))) >>> 0;
  }

  // Standard SHA-1 (RFC 3174) over the UTF-8 bytes of `str`.
  function sha1(str) {
    const bytes = new TextEncoder().encode(str);
    const bitLength = bytes.length * 8;

    // Message plus 0x80, zero-padded so the length is 56 mod 64, then the
    // 64-bit big-endian bit length.
    const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
    const message = new Uint8Array(paddedLength);
    message.set(bytes);
    message[bytes.length] = 0x80;

    const view = new DataView(message.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
    view.setUint32(paddedLength - 4, bitLength >>> 0);

    let h0 = 0x67452301;
    let h1 = 0xEFCDAB89;
    let h2 = 0x98BADCFE;
    let h3 = 0x10325476;
    let h4 = 0xC3D2E1F0;

    const w = new Uint32Array(80);
    for (let offset = 0; offset < paddedLength; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 80; i++) w[i] = leftRotate(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;

      for (let i = 0; i < 80; i++) {
        let f;
        let k;
        if (i < 20) {
          f = (b & c) | (~b & d);
          k = 0x5a827999;
        } else if (i < 40) {
          f = b ^ c ^ d;
          k = 0x6ed9eba1;
        } else if (i < 60) {
          f = (b & c) | (b & d) | (c & d);
          k = 0x8f1bbcdc;
        } else {
          f = b ^ c ^ d;
          k = 0xca62c1d6;
        }
        const temp = (leftRotate(a, 5) + f + e + k + w[i]) >>> 0;
        e = d;
        d = c;
        c = leftRotate(b, 30);
        b = a;
        a = temp;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
    }

    const digest = new Uint8Array(20);
    const digestView = new DataView(digest.buffer);
    [h0, h1, h2, h3, h4].forEach(function (h, i) {
      digestView.setUint32(i * 4, h);
    });

    let hex = '';
    for (let i = 0; i < 20; i++) hex += digest[i].toString(16).padStart(2, '0');
    return hex;
  }

  CT.sha1 = sha1;
})();

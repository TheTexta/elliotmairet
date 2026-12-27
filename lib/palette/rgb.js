/** @typedef {[number, number, number]} Rgb */

/** @param {Rgb} rgb */
export function rgbToHex(rgb) {
  return "#" + rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("");
}

/** @param {Rgb} rgb */
export function rgbToLab([red, green, blue]) {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });

  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const pivot = (value) =>
    value > 216 / 24389 ? Math.cbrt(value) : ((24389 / 27) * value + 16) / 116;
  const pivotX = pivot(x);
  const pivotY = pivot(y);
  const pivotZ = pivot(z);

  return [
    Number((116 * pivotY - 16).toFixed(4)),
    Number((500 * (pivotX - pivotY)).toFixed(4)),
    Number((200 * (pivotY - pivotZ)).toFixed(4)),
  ];
}

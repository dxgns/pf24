import sharp from "sharp";

const source = "dist/logo.png";
for (const size of [16, 32, 48, 128]) {
  await sharp(source)
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toFile(`dist/icon-${size}.png`);
}
console.log("Generated real PNG extension icons from PF24 source artwork.");

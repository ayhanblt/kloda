import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('generate-installer-assets.mjs uses macOS CoreGraphics/AppKit and must run on macOS.');
  process.exit(1);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const buildDir = join(root, 'apps/desktop/build');
const iconPath = join(root, 'apps/desktop/public/app-icon.png');
if (!existsSync(iconPath)) {
  throw new Error(`Missing source icon: ${iconPath}`);
}
mkdirSync(buildDir, { recursive: true });

const swiftSource = `
import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let iconPath = args[1]
let dmgBgPath = args[2]
let winBannerPath = args[3]
let winSmallPath = args[4]

guard let iconImage = NSImage(contentsOfFile: iconPath),
      let iconCG = iconImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load app icon\\n", stderr)
  exit(1)
}

func makeContext(width: Int, height: Int) -> CGContext {
  let cs = CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
  return CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: cs, bitmapInfo: bitmapInfo)!
}

func savePNG(_ image: CGImage, to path: String) {
  let rep = NSBitmapImageRep(cgImage: image)
  let data = rep.representation(using: .png, properties: [:])!
  try! data.write(to: URL(fileURLWithPath: path))
}

func saveBMP24(_ image: CGImage, to path: String) {
  let w = image.width
  let h = image.height
  let ctx = makeContext(width: w, height: h)
  ctx.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  guard let ptr = ctx.data else { exit(1) }
  let bytes = ptr.bindMemory(to: UInt8.self, capacity: w * h * 4)

  let rowStride = ((w * 3 + 3) / 4) * 4
  let pixelSize = rowStride * h
  let fileSize = 54 + pixelSize
  var bmp = Data(count: fileSize)
  bmp[0] = 0x42; bmp[1] = 0x4D // "BM"
  func put32(_ offset: Int, _ val: Int) {
    var v = UInt32(val).littleEndian
    withUnsafeBytes(of: &v) { bmp.replaceSubrange(offset..<(offset + 4), with: $0) }
  }
  func put16(_ offset: Int, _ val: Int) {
    var v = UInt16(val).littleEndian
    withUnsafeBytes(of: &v) { bmp.replaceSubrange(offset..<(offset + 2), with: $0) }
  }
  put32(2, fileSize); put32(10, 54); put32(14, 40)
  put32(18, w); put32(22, h); put16(26, 1); put16(28, 24); put32(34, pixelSize)

  for y in 0..<h {
    let srcRow = y * w * 4
    let dstRow = 54 + (h - 1 - y) * rowStride
    for x in 0..<w {
      let s = srcRow + x * 4
      let d = dstRow + x * 3
      bmp[d]     = bytes[s + 2] // B
      bmp[d + 1] = bytes[s + 1] // G
      bmp[d + 2] = bytes[s]     // R
    }
  }
  try! bmp.write(to: URL(fileURLWithPath: path))
}

func drawRoundedRect(_ ctx: CGContext, rect: CGRect, radius: CGFloat) {
  let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
  ctx.addPath(path)
}

func drawCenteredText(_ text: String, in rect: CGRect, size: CGFloat, weight: NSFont.Weight, color: NSColor) {
  let style = NSMutableParagraphStyle()
  style.alignment = .center
  let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: size, weight: weight),
    .foregroundColor: color,
    .paragraphStyle: style,
  ]
  NSAttributedString(string: text, attributes: attrs).draw(in: rect)
}

func drawLeftText(_ text: String, in rect: CGRect, size: CGFloat, weight: NSFont.Weight, color: NSColor) {
  let style = NSMutableParagraphStyle()
  style.alignment = .left
  let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: size, weight: weight),
    .foregroundColor: color,
    .paragraphStyle: style,
  ]
  NSAttributedString(string: text, attributes: attrs).draw(in: rect)
}

// 1. macOS DMG Background (660 x 440, pure white #FFFFFF for Finder black label contrast & seamless window resize)
do {
  let w = 660, h = 440
  let ctx = makeContext(width: w, height: h)
  ctx.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0) // #FFFFFF
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

  // Drop-zone cards at icon positions (left x=185, right x=475, y_cg=244)
  ctx.setFillColor(red: 0.965, green: 0.961, blue: 0.953, alpha: 1.0) // #F6F5F3
  ctx.setStrokeColor(red: 0.886, green: 0.878, blue: 0.859, alpha: 1.0) // #E2E0DB
  ctx.setLineWidth(1.2)
  for cx in [185.0, 475.0] {
    let r = CGRect(x: cx - 63, y: 181, width: 126, height: 126)
    drawRoundedRect(ctx, rect: r, radius: 22)
    ctx.drawPath(using: .fillStroke)
  }

  // Center arrow from left card to right card
  ctx.setStrokeColor(red: 0.227, green: 0.271, blue: 0.824, alpha: 0.90) // #3A45D2
  ctx.setLineWidth(2.8)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  ctx.move(to: CGPoint(x: 282, y: 244))
  ctx.addLine(to: CGPoint(x: 376, y: 244))
  ctx.move(to: CGPoint(x: 364, y: 255))
  ctx.addLine(to: CGPoint(x: 378, y: 244))
  ctx.addLine(to: CGPoint(x: 364, y: 233))
  ctx.strokePath()

  // Subtle horizontal divider above bottom utility row
  ctx.setStrokeColor(red: 0.925, green: 0.918, blue: 0.902, alpha: 1.0) // #ECEAE6
  ctx.setLineWidth(1.0)
  ctx.move(to: CGPoint(x: 72, y: 134))
  ctx.addLine(to: CGPoint(x: 588, y: 134))
  ctx.strokePath()

  // Small Kloda icon + title at top
  ctx.saveGState()
  drawRoundedRect(ctx, rect: CGRect(x: 268, y: 374, width: 32, height: 32), radius: 8)
  ctx.clip()
  ctx.draw(iconCG, in: CGRect(x: 268, y: 374, width: 32, height: 32))
  ctx.restoreGState()

  let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = nsCtx
  let titleColor = NSColor(red: 0.110, green: 0.102, blue: 0.094, alpha: 1.0) // #1C1A18
  let subtitleColor = NSColor(red: 0.369, green: 0.353, blue: 0.333, alpha: 1.0) // #5E5A55
  drawLeftText("Kloda", in: CGRect(x: 310, y: 375, width: 120, height: 30), size: 22, weight: .semibold, color: titleColor)
  drawCenteredText("Drag Kloda to Applications to install", in: CGRect(x: 80, y: 340, width: 500, height: 22), size: 13, weight: .regular, color: subtitleColor)
  NSGraphicsContext.restoreGraphicsState()

  savePNG(ctx.makeImage()!, to: dmgBgPath)
}

// 2. Windows Inno Setup Left Wizard Banner (164 x 314)
do {
  let w = 164, h = 314
  let ctx = makeContext(width: w, height: h)
  ctx.setFillColor(red: 0.110, green: 0.102, blue: 0.094, alpha: 1.0) // #1C1A18
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.setFillColor(red: 0.227, green: 0.271, blue: 0.824, alpha: 1.0) // #3A45D2 top accent bar
  ctx.fill(CGRect(x: 0, y: h - 4, width: w, height: 4))
  ctx.saveGState()
  drawRoundedRect(ctx, rect: CGRect(x: 42, y: 184, width: 80, height: 80), radius: 18)
  ctx.clip()
  ctx.draw(iconCG, in: CGRect(x: 42, y: 184, width: 80, height: 80))
  ctx.restoreGState()

  let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = nsCtx
  drawCenteredText("Kloda", in: CGRect(x: 12, y: 144, width: 140, height: 28), size: 20, weight: .semibold, color: .white)
  drawCenteredText("Local-First Backup", in: CGRect(x: 12, y: 120, width: 140, height: 18), size: 11, weight: .regular, color: NSColor(white: 0.72, alpha: 1.0))
  NSGraphicsContext.restoreGraphicsState()

  saveBMP24(ctx.makeImage()!, to: winBannerPath)
}

// 3. Windows Inno Setup Small Header Icon (55 x 58, pure white #FFFFFF background for modern header)
do {
  let w = 55, h = 58
  let ctx = makeContext(width: w, height: h)
  ctx.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0) // #FFFFFF
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.saveGState()
  drawRoundedRect(ctx, rect: CGRect(x: 4.5, y: 6, width: 46, height: 46), radius: 11)
  ctx.clip()
  ctx.draw(iconCG, in: CGRect(x: 4.5, y: 6, width: 46, height: 46))
  ctx.restoreGState()
  saveBMP24(ctx.makeImage()!, to: winSmallPath)
}
`;

const tmpSwift = join(tmpdir(), `kloda-assets-${process.pid}.swift`);
writeFileSync(tmpSwift, swiftSource);
try {
  execFileSync('swift', [
    tmpSwift,
    iconPath,
    join(buildDir, 'dmg-background.png'),
    join(buildDir, 'win-wizard-banner.bmp'),
    join(buildDir, 'win-wizard-small.bmp'),
  ], { stdio: 'inherit' });
  console.log('Generated dmg-background.png, win-wizard-banner.bmp, and win-wizard-small.bmp');
} finally {
  rmSync(tmpSwift, { force: true });
}

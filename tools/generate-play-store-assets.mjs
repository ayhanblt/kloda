import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('generate-play-store-assets.mjs uses macOS CoreGraphics/AppKit and must run on macOS.');
  process.exit(1);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(root, 'apps/mobile/store-assets/play-store');
const iconPath = join(root, 'apps/mobile/assets/icon.png');
if (!existsSync(iconPath)) {
  throw new Error(`Missing mobile icon: ${iconPath}`);
}
mkdirSync(outDir, { recursive: true });

const swiftSource = `
import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let iconPath = args[1]
let outIcon512 = args[2]
let outFeatureTR = args[3]
let outFeatureEN = args[4]

guard let iconImage = NSImage(contentsOfFile: iconPath),
      let iconCG = iconImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load mobile icon\\n", stderr)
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

func drawRoundedRect(_ ctx: CGContext, rect: CGRect, radius: CGFloat) {
  let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
  ctx.addPath(path)
}

func drawLeftText(_ text: String, in rect: CGRect, size: CGFloat, weight: NSFont.Weight, color: NSColor, lineHeightMultiple: CGFloat = 1.15) {
  let style = NSMutableParagraphStyle()
  style.alignment = .left
  style.lineHeightMultiple = lineHeightMultiple
  let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: size, weight: weight),
    .foregroundColor: color,
    .paragraphStyle: style,
  ]
  NSAttributedString(string: text, attributes: attrs).draw(in: rect)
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

// 1. Google Play App Icon (512 x 512, full-bleed opaque PNG)
do {
  let w = 512, h = 512
  let ctx = makeContext(width: w, height: h)
  ctx.setFillColor(red: 0.110, green: 0.102, blue: 0.094, alpha: 1.0)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.interpolationQuality = .high
  ctx.draw(iconCG, in: CGRect(x: 0, y: 0, width: w, height: h))
  savePNG(ctx.makeImage()!, to: outIcon512)
}

func renderFeatureGraphic(headline: String, subtitle: String, pills: [String], to path: String) {
  let w = 1024, h = 500
  let ctx = makeContext(width: w, height: h)

  // Warm dark base #1C1A18
  ctx.setFillColor(red: 0.110, green: 0.102, blue: 0.094, alpha: 1.0)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

  // Subtle indigo radial glow behind icon & right accent
  let cs = CGColorSpaceCreateDeviceRGB()
  let glowColors = [
    CGColor(red: 0.227, green: 0.271, blue: 0.824, alpha: 0.30),
    CGColor(red: 0.110, green: 0.102, blue: 0.094, alpha: 0.0),
  ] as CFArray
  if let grad = CGGradient(colorsSpace: cs, colors: glowColors, locations: [0, 1]) {
    ctx.drawRadialGradient(grad, startCenter: CGPoint(x: 190, y: 250), startRadius: 0, endCenter: CGPoint(x: 190, y: 250), endRadius: 340, options: [])
    ctx.drawRadialGradient(grad, startCenter: CGPoint(x: 920, y: 420), startRadius: 0, endCenter: CGPoint(x: 920, y: 420), endRadius: 320, options: [])
  }

  // Subtle card frame behind the hero icon
  ctx.setFillColor(red: 0.145, green: 0.137, blue: 0.129, alpha: 0.9)
  ctx.setStrokeColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.10)
  ctx.setLineWidth(1.5)
  drawRoundedRect(ctx, rect: CGRect(x: 96, y: 158, width: 164, height: 164), radius: 36)
  ctx.drawPath(using: .fillStroke)

  // Crisp Kloda icon (132 x 132)
  ctx.saveGState()
  drawRoundedRect(ctx, rect: CGRect(x: 112, y: 174, width: 132, height: 132), radius: 28)
  ctx.clip()
  ctx.interpolationQuality = .high
  ctx.draw(iconCG, in: CGRect(x: 112, y: 174, width: 132, height: 132))
  ctx.restoreGState()

  let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = nsCtx

  // Headline & Subtitle
  drawLeftText(headline, in: CGRect(x: 304, y: 274, width: 640, height: 76), size: 58, weight: .bold, color: .white)
  drawLeftText(
    subtitle,
    in: CGRect(x: 304, y: 178, width: 640, height: 88),
    size: 25,
    weight: .regular,
    color: NSColor(white: 0.80, alpha: 1.0),
    lineHeightMultiple: 1.25
  )

  // Pill badges
  var pillX: CGFloat = 304
  let pillY: CGFloat = 114
  let pillH: CGFloat = 38
  let pillFont = NSFont.systemFont(ofSize: 15, weight: .medium)
  for pill in pills {
    let textWidth = (pill as NSString).size(withAttributes: [.font: pillFont]).width
    let pillW = ceil(textWidth) + 32
    let pillRect = CGRect(x: pillX, y: pillY, width: pillW, height: pillH)
    ctx.setFillColor(red: 0.227, green: 0.271, blue: 0.824, alpha: 0.22)
    ctx.setStrokeColor(red: 0.48, green: 0.54, blue: 0.98, alpha: 0.45)
    ctx.setLineWidth(1.2)
    drawRoundedRect(ctx, rect: pillRect, radius: pillH / 2)
    ctx.drawPath(using: .fillStroke)
    drawCenteredText(pill, in: CGRect(x: pillX, y: pillY + 7, width: pillW, height: 22), size: 15, weight: .medium, color: NSColor(red: 0.88, green: 0.90, blue: 1.0, alpha: 1.0))
    pillX += pillW + 12
  }

  NSGraphicsContext.restoreGraphicsState()
  savePNG(ctx.makeImage()!, to: path)
}

// 2. Feature Graphic TR (1024 x 500)
renderFeatureGraphic(
  headline: "Kloda",
  subtitle: "Fotoğraflarınızı ve dosyalarınızı\\nkendi PC'nize ve bulutunuza güvenle yedekleyin",
  pills: ["Yerel Ağ & Uzak PC", "WebDAV · SMB · SFTP · Bulut", "Açık Kaynak · SHA-256"],
  to: outFeatureTR
)

// 3. Feature Graphic EN (1024 x 500)
renderFeatureGraphic(
  headline: "Kloda",
  subtitle: "Back up photos & files privately\\nto your own PC and cloud storage",
  pills: ["LAN & Remote PC", "WebDAV · SMB · SFTP · Cloud", "Open Source · SHA-256"],
  to: outFeatureEN
)
`;

const tmpSwift = join(tmpdir(), `kloda-play-assets-${process.pid}.swift`);
writeFileSync(tmpSwift, swiftSource);
try {
  execFileSync('swift', [
    tmpSwift,
    iconPath,
    join(outDir, 'app-icon-512.png'),
    join(outDir, 'feature-graphic-tr-1024x500.png'),
    join(outDir, 'feature-graphic-en-1024x500.png'),
  ], { stdio: 'inherit' });
  console.log('Generated Play Store icon and TR/EN feature graphics.');
} finally {
  rmSync(tmpSwift, { force: true });
}

"""Draws images/icon.png (128x128) for the Marketplace. Run: python3 scripts/make-icon.py"""
from PIL import Image, ImageDraw, ImageFont

S = 4  # supersampling factor
W = 128 * S
img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

def r(v):
    return int(v * S)

# Background: dark rounded square
d.rounded_rectangle([0, 0, W - 1, W - 1], radius=r(24), fill=(36, 41, 51, 255))

# Folder (git orange)
orange = (240, 80, 51, 255)
d.rounded_rectangle([r(16), r(18), r(58), r(36)], radius=r(6), fill=orange)   # tab
d.rounded_rectangle([r(16), r(26), r(112), r(84)], radius=r(8), fill=orange)  # body

# ".git" label
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", r(26))
text = ".git"
bbox = d.textbbox((0, 0), text, font=font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
d.text(((W - tw) / 2 - bbox[0], r(55) - th / 2 - bbox[1]), text, font=font, fill=(255, 255, 255, 255))

# Tree lines under the folder: an Explorer-like hierarchy hint
line = (200, 208, 220, 255)
d.line([r(28), r(92), r(28), r(108)], fill=line, width=r(3))
d.line([r(28), r(97), r(40), r(97)], fill=line, width=r(3))
d.line([r(28), r(108), r(40), r(108)], fill=line, width=r(3))
for x, y in [(48, 97), (48, 108)]:
    d.ellipse([r(x - 4), r(y - 3.5), r(x + 4), r(y + 3.5)], fill=orange)
d.line([r(56), r(97), r(100), r(97)], fill=line, width=r(3))
d.line([r(56), r(108), r(88), r(108)], fill=line, width=r(3))

img.resize((128, 128), Image.LANCZOS).save("images/icon.png")

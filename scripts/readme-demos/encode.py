"""Compose a 25 fps tracking shot over real, double-resolution DOM snapshots.

Each move approaches an interaction on the preceding snapshot. The snapshot
changes at contact. If the result is elsewhere, the camera follows it after
contact. All framing and pointer coordinates are in CSS pixels.
"""
import hashlib
import json
import math
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageSequence

ROOT = Path(__file__).resolve().parents[2]
W, H, FPS = 768, 432, 25
DPR = 2
ASPECT = H / W
FRAME_MS = 1000 // FPS
R = Image.Resampling


def ease(t, entering=True, leaving=True):
    # Integrate a smooth velocity ramp, a cruise and a slightly longer brake.
    # Skip the ramps between consecutive drag samples.
    a = .27 if entering else 0
    b = .43 if leaving else 0
    area = 1 - (a+b)/2
    if t < a:
        u = t/a
        return a * u**3 * (1-u/2) / area
    if t > 1-b:
        u = (1-t)/b
        return 1 - b * u**3 * (1-u/2) / area
    return (t-a/2) / area


def mix(a, b, t):
    return tuple(x + (y-x)*t for x, y in zip(a, b))


def clamp(t, limit=1):
    return max(0, min(t, limit))


def camera(state, width=1440):
    x, y, zoom = state["focus"]
    w = width / max(zoom, 1)
    return clamp(x-w/2, width-w), clamp(y-w*ASPECT/2, (width-w)*ASPECT), w


def travel(start, end):
    x, y, w = start
    u, v, z = end
    return math.hypot(u-x+(z-w)/2, v-y+(z-w)*ASPECT/2)


def path(start, end, t, width):
    # Geometric width interpolation gives equal relative steps in zoom.
    if start == end or t <= 0:
        return start, 0 if t <= 0 else t
    if t >= 1:
        return end, 1
    w, z = start[2], end[2]
    ratio = math.log(z/w)
    p = math.expm1(t*ratio) / math.expm1(ratio) if abs(ratio) > 1e-6 else t
    x, y, span = mix(start, end, p)
    # Widen the shot while crossing between distant close-ups. Grow into
    # available space on each side so the path never hits a clamping kink.
    d = max(0, travel(start, end) - .3*max(w, z) - .25*abs(z-w))
    padding = .58 * d * (4*p*(1-p))
    room = width-span
    f = math.tanh(padding/room) if room > 1e-6 else 0
    return (x*(1-f), y*(1-f), span+room*f), p


def move_time(start, end, requested):
    w, z = start[2], end[2]
    pan = travel(start, end) / math.sqrt(w*z)
    zoom = abs(math.log(z/w))
    return max(requested, min(1.28, .72*math.hypot(pan, zoom)))


def project(cam, xy):
    x, y, w = cam
    return ((xy[0]-x)*W/w, (xy[1]-y)*W/w)


def visible(cam, pointer):
    if pointer is None:
        return False
    a, b = project(cam, pointer)
    return 0 <= a < W and 0 <= b < H


def contact_camera(start, end, target, origin, width):
    if target is None:
        return end
    arrived = origin is not None and math.dist(origin, target) < 6
    if visible(start, target) and (arrived or not visible(end, target) or end[2] > 1.22*start[2]):
        return start
    if visible(end, target):
        return end
    return camera({"focus": (*target, width / end[2])}, width)


def mouse():
    points = [(x*4, y*4) for x,y in
              [(3,2),(4,20),(9,16),(13,24),(17,22),(13,14),(19,13)]]
    im = Image.new("RGBA", (96,112))
    ImageDraw.Draw(im).polygon([(x+2,y+6) for x,y in points], (20,15,36,100))
    im = im.filter(ImageFilter.GaussianBlur(6))
    d = ImageDraw.Draw(im)
    d.polygon(points, "#292332")
    d.line([*points, points[0]], fill="white", width=6, joint="curve")
    return im


def ripple(t):
    im = Image.new("RGBA", (160,160))
    r = 4*(4+13*(1-(1-t)**2))
    a = round(210*(1-t))
    ImageDraw.Draw(im).ellipse((80-r,80-r,80+r,80+r),
                              fill=(127,78,203,a//6), outline=(118,61,198,a), width=7)
    return im.resize((40,40), R.LANCZOS)


POINTER = mouse()
ARROW = POINTER.resize((22,26), R.LANCZOS)
PRESSED = POINTER.resize((18,21), R.LANCZOS)
RINGS = [ripple(i/8) for i in range(8)]


def view(im, cam):
    x, y, w = cam
    box = (DPR*x, DPR*y, min(im.width, DPR*(x+w)), min(im.height, DPR*(y+w*ASPECT)))
    return im.resize((W,H), R.BICUBIC, box=box)


def point(frame, cam, cursor, click_at=None, age=100, opacity=1):
    if cursor is None and click_at is None:
        return frame
    im = frame.copy()
    if click_at is not None and age < len(RINGS):
        a, b = project(cam, click_at)
        ring = RINGS[age]
        im.paste(ring, (round(a)-20, round(b)-20), ring)
    if cursor is not None and opacity > 0:
        a, b = project(cam, cursor)
        pointer = PRESSED if age < 2 else ARROW
        alpha = pointer.getchannel("A")
        if opacity < 1:
            alpha = alpha.point(lambda n: int(n*opacity))
        im.paste(pointer, (round(a)-3, round(b)-2), alpha)
    return im


def pointer_path(a, b, t):
    if a is None:
        return b, t
    if b is None:
        return a, 1-t
    return mix(a, b, t), 1


def palette(samples):
    # Subsample *after* final-size rasterization to retain the antialiasing
    # colors. Include both dominant neutral tones and sparse colored controls.
    sheet = Image.new("RGB", (256,144*len(samples)))
    for i, im in enumerate(samples):
        sheet.paste(im.resize((256,144), R.NEAREST), (0,144*i))
    entries = {}
    # Pillow's non-dithered lookup samples RGB at multiples of four. Separate
    # lookup colors from display colors, preserving exact white and UI fills.
    def add(color):
        entries.setdefault(tuple(v & 252 for v in color), color)

    add((255,255,255))
    for method, count in [(Image.Quantize.MEDIANCUT, 12), (Image.Quantize.MAXCOVERAGE, 24)]:
        rgb = sheet.quantize(colors=count, method=method).getpalette()
        for j in range(0, min(len(rgb), count*3), 3):
            add(rgb[j:j+3])
    for v in [*range(0,225,16), 232, 240, 246, 249]:
        add((v,v,v))
    pal = Image.new("P", (1,1))
    pal.putpalette(bytes(v for color in entries for v in color))
    return pal, bytes(v for color in entries.values() for v in color)


def encode(name, *, result=None):
    work = ROOT / ".harness-tmp" / "readme-demos" / name
    result = Path(result) if result else ROOT / "docs" / "media" / ("demo-"+name+".gif")
    shots = json.loads((work/"shots.json").read_text(encoding="utf8"))

    @lru_cache(maxsize=2)
    def source(i):
        with Image.open(work/shots[i]["path"]) as im:
            return im.convert("RGB")

    width = source(0).width/DPR
    cameras = [camera(s, width) for s in shots]
    pointers = [s["cursor"] for s in shots]
    # Cache stationary backgrounds. During a hold, only render the click
    # feedback frames and issue the remaining time as a single GIF delay.
    stills = [view(source(i), cam) for i, cam in enumerate(cameras)]
    samples = []
    for i, (f, cam, xy) in enumerate(zip(stills, cameras, pointers)):
        point(f, cam, xy).save(work/f"view-{i:02}.png", compress_level=2)
        samples.append(point(f, cam, xy, xy, 2).resize((256,144), R.NEAREST))
    pal, display = palette(samples)
    images, delays = [], []
    clock = 0
    clicked, at = None, -100

    def background(index, cam):
        if cam == cameras[index]:
            return stills[index]
        return view(source(index), cam)

    def show(f, cam, xy, n=1, opacity=1):
        nonlocal clock
        while n > 0:
            age = clock-at
            frame = point(f, cam, xy, clicked, age, opacity)
            indexed = frame.quantize(palette=pal, dither=Image.Dither.NONE)
            indexed.putpalette(display)
            images.append(indexed)
            count = 1 if age < len(RINGS) else n
            delays.append(count*FRAME_MS)
            clock += count
            n -= count

    short = [s["hold"] <= .08 and s["move"] <= .18 and not s["click"] for s in shots]
    for i, s in enumerate(shots):
        cam, xy = cameras[i], pointers[i]
        hold = max(1, round(s["hold"]*FPS))
        landing = cam
        if i:
            start, origin = cameras[i-1], pointers[i-1]
            if s["click"]:
                landing = contact_camera(start, cam, xy, origin, width)
            carry = short[i] and i+1 < len(shots) and short[i+1]
            flowing = short[i] and short[i-1]
            duration = s["move"]
            if flowing or carry:
                duration += (hold-1)/FPS
                hold = 1
            else:
                duration = move_time(start, landing, duration)
            if landing != cam:
                duration = move_time(start, landing, min(duration, .38))
            n = round(duration*FPS)
            # Land on the next sampled state on the following tick. Do not
            # double an endpoint during a rapid series of selection updates.
            for j in range(1, n+1):
                t = ease(j/(n+1), not flowing, not carry)
                c, p = path(start, landing, t, width)
                cursor, opacity = pointer_path(origin, xy, p)
                source_index = i if not s["click"] and s["move"] == 0 else i-1
                show(background(source_index, c), c, cursor, opacity=opacity)
        if s["click"] and xy:
            clicked, at = xy, clock
            if i:
                # Two frames of press on the actual target precede the result.
                show(background(i-1, landing), landing, xy, 2)
        if landing != cam:
            n = round(move_time(landing, cam, .48)*FPS)
            for j in range(n):
                c, _ = path(landing, cam, ease(j/n), width)
                show(background(i,c), c, xy)
        show(stills[i], cam, xy, hold)

    # Reframe smoothly, dissolve the UI over five ticks near the wider end,
    # and fade the pointer during the reset so it doesn't suggest another drag.
    start, end = cameras[-1], cameras[0]
    n = round(move_time(start, end, .72)*FPS)
    mid = round(n*(.68 if end[2] > start[2] else .35 if start[2] > end[2] else .5))
    last = len(shots)-1
    for j in range(1,n+1):
        t = ease(j/n)
        c, _ = path(start, end, t, width)
        m = ease(clamp((j-mid+2)/5))
        f = background(0 if m == 1 else last, c)
        if 0 < m < 1:
            f = Image.blend(f, background(0,c), m)
        xy = pointers[last] if j < mid else pointers[0]
        opacity = ease(clamp(abs(j-mid)/5))
        show(f, c, xy, opacity=opacity)

    output = work/"render.gif"
    images[0].save(output, save_all=True, append_images=images[1:], duration=delays,
                   loop=0, disposal=1, palette=display, optimize=False)
    with Image.open(output) as gif:
        assert gif.size == (W,H) and gif.info["loop"] == 0
        timings = [f.info["duration"] for f in ImageSequence.Iterator(gif)]
    assert sum(timings) == clock*FRAME_MS and all(t >= FRAME_MS for t in timings)
    data = output.read_bytes()
    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_bytes(data)
    info = dict(id=name, status="encoded", final=str(result.relative_to(ROOT)),
                sha256=hashlib.sha256(data).hexdigest(), size=len(data),
                duration_ms=sum(timings), states=len(shots), frames=len(timings),
                fps=FPS, dimensions=[W,H])
    (work/"info.json").write_text(json.dumps(info, indent=2), encoding="utf8")
    print(json.dumps(info))
    return info

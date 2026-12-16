#!/usr/bin/env python3
"""
Add, list or remove photo + video pairs directly in this project folder (no browser needed).
The files go into media/<id>/ and are listed in data/targets.json, exactly like the admin page does.
Commit and push the folder afterwards and GitHub Pages serves (streams) them.

    python3 add_pair.py add photo.jpg video.mp4 --title "Wedding card"
    python3 add_pair.py list
    python3 add_pair.py remove <id>
    python3 add_pair.py hide <id>      /  show <id>
"""
import argparse, json, os, random, shutil, string, sys, time

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data", "targets.json")
MAX_MB = 95


def load():
    if not os.path.exists(DATA):
        return {"version": 1, "targets": []}
    with open(DATA, encoding="utf-8") as f:
        return json.load(f)


def save(data):
    os.makedirs(os.path.dirname(DATA), exist_ok=True)
    with open(DATA, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


def photo_info(path):
    """Returns (width, height, thumb data URL or None). Uses Pillow when installed."""
    try:
        from PIL import Image, ImageOps
        import base64, io
        im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        w, h = im.size
        t = im.copy()
        t.thumbnail((220, 220))
        buf = io.BytesIO()
        t.save(buf, "JPEG", quality=70)
        return w, h, "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    except ImportError:
        return None, None, None  # the AR camera reads the size itself when the photo loads


def cmd_add(a):
    for p in (a.photo, a.video):
        if not os.path.isfile(p):
            sys.exit(f"File not found: {p}")
    mb = os.path.getsize(a.video) / 1048576
    if mb > MAX_MB:
        sys.exit(f"The video is {mb:.0f} MB; GitHub refuses files over 100 MB. Export it smaller (e.g. 720p).")
    pid = time.strftime("%Y%m%d-") + "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
    folder = os.path.join(ROOT, "media", pid)
    os.makedirs(folder)
    pext = os.path.splitext(a.photo)[1].lower() or ".jpg"
    vext = os.path.splitext(a.video)[1].lower() or ".mp4"
    shutil.copyfile(a.photo, os.path.join(folder, "photo" + pext))
    shutil.copyfile(a.video, os.path.join(folder, "video" + vext))
    w, h, thumb = photo_info(a.photo)
    entry = {"id": pid, "title": a.title or os.path.splitext(os.path.basename(a.photo))[0],
             "active": True, "createdAt": int(time.time() * 1000),
             "image": f"media/{pid}/photo{pext}", "video": f"media/{pid}/video{vext}"}
    if w:
        entry.update(width=w, height=h, thumb=thumb)
    data = load()
    data.setdefault("targets", []).append(entry)
    save(data)
    print(f"Added {entry['title']!r} as {pid} ({mb:.1f} MB video).")
    if vext in (".mov", ".webm"):
        print("Note: MP4 (H.264) plays on every phone; .mov/.webm may not.")


def cmd_list(_):
    for t in load().get("targets", []):
        print(f"{t['id']}  {'live  ' if t.get('active', True) else 'hidden'}  {t['title']}  ({t['video']})")


def find(data, pid):
    for t in data.get("targets", []):
        if t["id"] == pid:
            return t
    sys.exit(f"No pair with id {pid}. Run: python3 add_pair.py list")


def cmd_remove(a):
    data = load()
    find(data, a.id)
    data["targets"] = [t for t in data["targets"] if t["id"] != a.id]
    save(data)
    shutil.rmtree(os.path.join(ROOT, "media", a.id), ignore_errors=True)
    print(f"Removed {a.id}.")


def cmd_toggle(a, active):
    data = load()
    find(data, a.id)["active"] = active
    save(data)
    print(f"{'Shown' if active else 'Hidden'}: {a.id}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("add"); p.add_argument("photo"); p.add_argument("video"); p.add_argument("--title")
    sub.add_parser("list")
    for name in ("remove", "hide", "show"):
        sub.add_parser(name).add_argument("id")
    a = ap.parse_args()
    {"add": cmd_add, "list": cmd_list, "remove": cmd_remove,
     "hide": lambda x: cmd_toggle(x, False), "show": lambda x: cmd_toggle(x, True)}[a.cmd](a)


if __name__ == "__main__":
    main()

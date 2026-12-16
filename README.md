# AR Camera

Point your phone at a saved photo and its video plays on top of it, following the photo as you move.
This is a static website: it runs on GitHub Pages with no server, no database and no paid service.

- **`index.html`**: the AR camera that visitors use.
- **`manage-y0yn6gpk9v0x.html`**: your private admin page, where you add, hide and delete photo + video pairs.
  It is not linked from anywhere; bookmark it. It asks for the admin username and password.

Your photos and videos are stored in this GitHub repository itself (`media/` and `data/targets.json`).
The admin page saves them for you through GitHub, using an access token that is stored encrypted with your admin password.

---

## 1. Try it on your phone from your computer (local test)

You need **Python 3** on your computer (macOS and Linux usually have it; on Windows install it from python.org).

1. Open a terminal in this folder and run:

   ```
   python3 serve.py
   ```

   (On Windows: `py serve.py`.) It prints addresses like `https://192.168.1.23:8443/`.

2. Connect your phone to the **same Wi-Fi** as your computer and open the "On your phone" address.
3. Your phone warns that the connection is not private. That is expected for a local test,
   because the server uses a home-made certificate:
   - **Android / Chrome:** tap *Advanced* → *Proceed to …*
   - **iPhone / Safari:** tap *Show Details* → *visit this website* → *Visit Website*
4. On the phone, open the **Private admin** address that `serve.py` prints (`…/manage-y0yn6gpk9v0x.html`), log in,
   choose **Test on this device**, pick a photo and a video and tap *Save for testing*.
   Test pairs stay in that phone's browser only. Nothing is uploaded.
5. Tap **Open AR camera** → **Start AR camera**, allow the camera, and point it at the photo
   (shown on your computer screen or printed).

**No photo yet?** The home page has no demo links, but you can still type the addresses: open `https://<address>/?card` on your computer to show the demo card, and
`https://<address>/?demo` on your phone to scan it.

**Phone can't reach the address?** Check both are on the same Wi-Fi (not a guest network),
and allow Python through your computer's firewall when asked (Windows shows a pop-up).

## 2. Publish on GitHub Pages

1. Create a **public** repository on GitHub, for example `ar-camera`.
   (GitHub Pages on a free account needs a public repository, so anyone who finds the repository can see its files.)
2. Upload **everything in this folder** to the repository, keeping the folders
   (`css/`, `js/`, `vendor/`, `data/`). Include the hidden file `.nojekyll`.
   On the GitHub website: *Add file → Upload files*, drag the folder contents in, *Commit changes*.
   You do not need to upload `.local-cert/`.
3. In the repository: *Settings → Pages → Build and deployment → Source: Deploy from a branch*,
   branch **main**, folder **/ (root)**, *Save*.
4. After a minute or two your site is at `https://<your-user>.github.io/ar-camera/`.

### Adding pairs from your computer instead (optional)
You can also put pairs straight into the project folder, then upload or push it to GitHub:

```
python3 add_pair.py add photo.jpg video.mp4 --title "Wedding card"
python3 add_pair.py list
python3 add_pair.py remove <id>
```

This copies the files into `media/<id>/` and updates `data/targets.json`, the same as the admin page.
`python3 serve.py` streams them straight away for local testing.

## 3. Admin login and connecting GitHub

**Private admin link:** `https://<your-user>.github.io/<repo>/manage-y0yn6gpk9v0x.html`
(locally: `https://<address>:8443/manage-y0yn6gpk9v0x.html`). The home page does not link to it.

**Login:** username `mkcl-ar-camera`, password `mkcl-ar-camera` (as requested). Change the password before you
connect GitHub: see "How safe is this?" below.

**Connect GitHub once** so the admin page can save to your repository:

1. Go to <https://github.com/settings/personal-access-tokens/new> (Fine-grained token).
2. Name it "AR Camera admin". Choose an expiration date, for example one year.
3. *Repository access*: **Only select repositories** → your AR repository.
4. *Permissions → Repository permissions → Contents*: **Read and write**. Leave everything else as it is.
5. *Generate token* and copy it (it starts with `github_pat_`).
6. Open the private admin link, log in, choose **Publish to GitHub**, paste the token, tap *Connect*.

The token is then saved in `data/admin-lock.json`, encrypted with your admin username and password.
From then on, logging in with the username and password is enough, on any phone or computer.

### How safe is this?
- The website is public, so anyone can download its files, including the private admin page and the
  encrypted `admin-lock.json`. The private link only keeps the page out of sight; the **password** is what
  protects uploads: without it the token cannot be decrypted, and without the token nothing can be changed.
- The password is therefore only as safe as it is hard to guess. `mkcl-ar-camera` is the same as the username
  and easy to guess, so change it (Admin → Account → *Change admin username or password*) to a long one
  **before** connecting GitHub. Until GitHub is connected, the page downloads a new `admin-lock.json`:
  put it in the project's `data/` folder (replacing the old one) before you upload the folder.
- GitHub keeps the history of every file. If you change the password **after** connecting GitHub, the old
  encrypted file still exists in the history, so also replace the token: delete the old one at
  <https://github.com/settings/personal-access-tokens>, create a new one, and connect again.
- If you lose a phone that stays logged in, delete the token on GitHub; nothing else is needed.

## 4. Everyday use

- **Add a pair:** private admin link → choose photo → choose video → *Save and publish*. It appears in the AR camera about a minute later
  (the admin page tells you when it is live).
- **Hide / Show:** keeps the files but the AR camera ignores the pair.
- **Delete:** removes the photo and video from the repository.

### Photos that work well
Use the same picture you will print or display, with plenty of detail and contrast. Plain skies, blank walls or
very blurry pictures are hard to recognise; the admin page rates each photo when you pick it.

### Videos that work well
- **MP4 (H.264)** plays on every phone. iPhone `.MOV` files are often HEVC, which many Android phones can't play.
  On iPhone you can record compatible video with *Settings → Camera → Formats → Most Compatible*.
- Each video must be under **95 MB** (GitHub refuses files over 100 MB).
- Viewers download the whole video, so smaller is faster: 720p at about 10 MB starts much sooner than 40 MB.
- Videos stream from the repository: playback starts once the first part has downloaded.
  This works best when the MP4 is "fast start" (its index is at the beginning). Most editing apps do this;
  if a video starts slowly, fix it with `ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4`.

### Limits (GitHub Pages)
Site up to 1 GB in total, and roughly 100 GB of downloads per month. With 40 MB videos that is about 2,500 plays a month.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "The live camera only works over HTTPS" | Use the GitHub Pages address or `python3 serve.py` (not `--http`) |
| Camera blocked inside WhatsApp / Instagram | Open the link in Chrome or Safari. The page also offers "Take photo instead" |
| Video won't play on some phones | Convert it to MP4 (H.264) |
| The photo is not recognised | Fill more of the screen with it, avoid glare, use a more detailed photo |
| New pair not showing yet | Wait a minute, then reload. GitHub Pages takes a moment to update |

## What's in the folder

```
index.html        AR camera (the page visitors open)
manage-y0yn6gpk9v0x.html  Private admin page (login required)
css/app.css       Styles
js/viewer.js      Camera, recognition loop, video overlay
js/tracker.js     Photo recognition and tracking (OpenCV ORB + optical flow)
js/admin.js       Admin page logic
js/github.js      Saves to GitHub (one commit per change)
js/lock.js        Admin login (encrypts the GitHub token with your password)
js/data.js        Reads saved pairs; test-mode storage
js/geometry.js    Perspective maths for placing the video
js/demo.js        Demo card and animation
js/config.js      Settings (usually nothing to change)
js/cv-loader.js   Loads OpenCV
vendor/opencv.js  OpenCV 4.10 for the browser (Apache 2.0 licence)
data/targets.json List of published pairs (the admin page updates it)
data/admin-lock.json  Encrypted admin login
serve.py          Local HTTPS test server (not needed on GitHub Pages)
add_pair.py       Adds pairs to the folder from the command line (optional)
media/            Your photos and videos (created when you add the first pair)
.nojekyll         Tells GitHub Pages to serve files as they are
```

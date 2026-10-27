# Artwork

The band's drawings, cut out of their scans as transparent masks. The page fills each one with the current ink color, so they follow the paper button.

| File | Where it shows up |
|---|---|
| `flower.png` | The big logo beside the ROADIE title |
| `flower-loose.png` | Twirls while Roadie is working on an answer |
| `spiral.png` | On the SEND button and beside each suggested question |

The original scans are in `art-src/`. To add a drawing, cut it out the same way: dark ink becomes solid, light paper becomes clear. Then use it in CSS with `class="ink-art"` and `--art: url("art/yourfile.png")`.

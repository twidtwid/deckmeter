# DeckMeter artwork

Run `npm ci` and `npm run marketplace:media` from the repository root with
Node.js 24+, ImageMagick and librsvg on your PATH. The same command refreshes
the social preview and the Marketplace artwork.

| File                                           | Pixels     | Content                                        |
| ---------------------------------------------- | ---------- | ---------------------------------------------- |
| `assets/social-preview.png` and `.jpg`         | 1280 × 640 | GitHub preview                                 |
| `assets/profile-mini.png`                      | 1920 × 960 | Stream Deck Mini profile, for the main README  |
| `marketplace/media/thumbnail.png`              | 1920 × 960 | The first nine keys of the Galleon profile     |
| `marketplace/media/gallery-01-live-status.png` | 1920 × 960 | The Galleon profile: screen, keys and open row |
| `marketplace/media/gallery-02-controls.png`    | 1920 × 960 | What a key says when there is a problem        |
| `marketplace/media/gallery-03-workflows.png`   | 1920 × 960 | Stream Deck + touch strip and dials            |
| `marketplace/media/gallery-04-key-actions.png` | 1920 × 960 | What DeckMeter reads                           |
| `marketplace/media/app-icon.png`               | 288 × 288  | Maker Console icon                             |

The gallery keeps its original filenames for existing links. The generator
reads the keys and dials from the bundled profiles and draws them with the
plugin's own code. All readings are made up. The Galleon image shows the profile,
not the exact shape of the device.

`marketplace/media/drawn.json` records what each image was drawn from.
`npm run marketplace:check`, part of `npm run check`, fails when the images are
older than the drawings.

Before uploading, compare the generated images with the [listing](LISTING.md)
and complete the [Marketplace checklist](../MARKETPLACE.md). GitHub's social
preview is a separate repository setting.

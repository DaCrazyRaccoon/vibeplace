# Branding

## Site name

The name shows in the browser tab, the header, link previews and emails.

1. Open `.env` in a text editor and change `BRAND_NAME`, or run `./vibeplace.sh setup`.
2. Rebuild, because the web app gets the name at build time:
   ```sh
   ./vibeplace.sh rebuild      # Windows: vibeplace.cmd rebuild
   ```

## Logo and browser icon

1. Save your logo as `branding/logo.png`. A square PNG of 512 x 512 pixels works best; it is
   also the browser tab icon.
2. Run `./vibeplace.sh rebuild`.

Delete the file and rebuild to go back to the default logo.

An instance made with `./vibeplace.sh new NAME` has its own folder: save its logo as
`instances/NAME/branding/logo.png` and run `./vibeplace.sh rebuild NAME`. Instances never share
a name or a logo ([several instances](instances.md)).

## Email sender

`SMTP_FROM` in `app.env`, for example `SMTP_FROM="My Place <no-reply@example.com>"`. Restart
afterwards. See [email](email.md).

## Community rules

The sign-up page shows the rules. They come from switches in `app.env` (restart afterwards):

| Setting | Default | Rule shown |
|---|---|---|
| `ALLOW_MULTI_ACCOUNT` | `false` | Several accounts per person |
| `ALLOW_OFFENSIVE_CONTENT` | `false` | Offensive content |
| `ALLOW_EXPLICIT_CONTENT` | `false` | Explicit content |
| `ALLOW_GRIEFING` | `false` | Painting over others to destroy |
| `ALLOW_KIND_GRIEFING` | `true` | Friendly art wars |
| `ALLOW_POLITICAL_GRIEFING` | `false` | Political griefing |
| `ALLOW_VPN` | `false` | VPN use |
| `ALLOW_BOTS` | `false` | Automation |
| `EXTRA_RULES` | empty | Your own extra rule text |

The switches change the text only. Enforcement is by your staff.

## Colours

The colours are CSS variables at the top of `web/src/index.css`: one block for the light theme
(`:root`) and one for the dark theme (`.dark`). The brand colour is `--primary`, written as
hue, saturation and lightness:

```css
--primary: 225 73% 57%; /* #4169E1 */
```

Change the values in both blocks and rebuild.

## Texts

Every text of the web app is in `web/src/i18n/en.ts`, one line per text. Edit and rebuild. The
project keeps labels short (a few words) and uses no long descriptions.

## Fonts and layout

The web app is a normal React project in `web/` (Tailwind CSS, shadcn/ui components). See
[development](development.md) to run it with live reload while you change it.

## Keeping your changes when you update

A name, a logo and settings survive every update, because they live outside the code (`.env`,
`app.env`, `branding/`). Changes inside `web/` or `server/` are changes to the code: keep them
in your own Git fork and merge new versions into it.

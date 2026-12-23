# claude-design-images

A connector that gives **Claude Design** real images. You ask for a design on claude.ai; Claude asks this program, running on your computer, for the artwork; ChatGPT or Gemini makes it **through your own browser login**; the finished image goes back into the design. No image API and no API key.

It is made for interface art: 9-slice panel frames, buttons, icons, badges, dividers, backgrounds, textures and illustrations.

## What you need

- Windows, Node.js 22 or newer, Microsoft Edge
- ChatGPT and/or Gemini logged in in Edge
- A claude.ai account that may add custom connectors (on Team and Enterprise plans only an owner can)

## Set up

1. `npm install`
2. Copy `config.example.json` to `config.json`. For Gemini, set `accountName` to the name on your Google account and `accountIndex` to the number in `gemini.google.com/u/N`.
3. In Edge, open `edge://inspect/#remote-debugging` and tick **Allow remote debugging for this browser instance**.
4. `npm start`. It prints the connector address. Keep it private: anyone who has it can use your plans.
5. Add the address at [claude.ai/customize/connectors](https://claude.ai/customize/connectors) as a custom connector.

Then ask for a design in a new chat, for example: *"Make a Design of a settings modal for my fantasy game. Make the frame and buttons with the design images connector."*

The first image after a start makes Edge ask whether to allow access. Click **Allow**. The program only opens and uses its own windows; it never lists or reads your other tabs.

## Using pictures you already have

Put them into the `library` folder, in subfolders if you like: screenshots, sketches, finished buttons and icons, logos, notes. Then say so in the chat, for example *"look at the screenshots in shop/ and redesign that page with the buttons from ui/"*. There is nothing to attach.

- **To look at**, Claude gets a copy small enough to send. It can open one part of a large picture again to see the details.
- **To use in the design**, it gets the picture itself, with its transparency and the CSS to place it.
- **To stretch it**, Claude can measure a panel, button, bar or ribbon: which parts must keep their shape and which middle may grow (9-slice). It gets the numbers, the CSS and a preview, so you do not have to work them out.
- **Notes** (`.md`, `.txt`, `.json`, `.csv`, and `.svg` as its source) are read as text. A note is a good place for sizes, stretch numbers of panels and rules of your project.

These files go to Claude only, never to ChatGPT or Gemini. Nothing outside the folder can be opened, and metadata such as the camera or location is removed from pictures first. Anyone who has your connector address can open what is in the folder, so keep private things out of it.

## Saving finished images into your project

When a design is approved, ask for example *"export the images to ui/shop, named like the files in my notes"*. Claude saves the images made with this program under the names your project uses, as `.png`, `.webp` or `.jpg`. They are made from the full-size originals, so they are better than the copies in the design.

It also writes `<design>.layout.json`: the size and stretch numbers of every image, and where each one goes on which screen. A developer, a script or a coding assistant can build the real interface from it.

Set the folder with `exportFolder` in `config.json`; without it, everything goes to `exports` in this folder. Claude cannot write anywhere else, and only images and that list. A file that exists is replaced only when Claude says so in its request, which it is told to do only after asking you, and the old file is always kept in `design-assets/_old`.

## Matching a look, and changing an image

- **Your own example.** Put a picture into the `references` folder, for example a screenshot of your game, and say *"use my-game.png as the style reference"*. It goes along with every image of that style.
- **One set.** Claude passes the first finished image along with the next ones, so they look like they belong together. You can also ask for it: *"make the button match the settings frame"*.
- **Edits.** *"Same frame, but darker wood"* starts from the existing image and keeps the rest. The old version is kept in `design-assets/_old`.

The pictures in `references` and the images made earlier are sent to ChatGPT or Gemini when they are used, and nothing else on the computer can be. Metadata such as the camera or location is removed first.

## Rules it enforces

- One image per request, with a concrete description, a size and a style.
- One saved style for all images of a design, so they look like one set.
- No text inside images. Words are real text in the design.
- A daily limit per service (`maxPerDay`, 50 by default).
- An existing image is never overwritten without asking, and the old version is kept.

## What happens to an image

The object is generated on a flat magenta or green background, which is then removed together with its colour tint. Frames are measured, so the CSS that comes back has the right 9-slice numbers. Files are kept under about 105 KB, because claude.ai takes about 150,000 characters per result. Everything is also saved under `design-assets/`, including the full-size original.

## Settings (`config.json`)

| Setting | Meaning |
| --- | --- |
| `defaultProvider` | `chatgpt` or `gemini`. You can also ask for one of them in the chat. |
| `chatgpt.enabled`, `gemini.enabled` | Turn a service off. |
| `chatgpt.maxPerDay`, `gemini.maxPerDay` | Daily limit. |
| `gemini.modes` | Names from Gemini's mode menu to use for `standard` and `best` quality. Empty leaves the menu alone. |
| `exportFolder` | The folder finished images are saved into, e.g. `"C:/my-game/assets"`. It must exist. Empty means `exports` in this folder. |
| `tunnel` | See below. |

## The address

claude.ai reaches this program through a tunnel. There are two ways:

**Permanent address (recommended), with a free ngrok account.** You add the connector in claude.ai once.

1. Sign up at [ngrok.com](https://ngrok.com). The free plan includes 1 GB of traffic and 20,000 requests a month, and one fixed domain that ngrok picks for you.
2. Copy that domain from [dashboard.ngrok.com/domains](https://dashboard.ngrok.com/domains) (it ends in `.ngrok-free.dev` or `.ngrok-free.app`) and your authtoken from [dashboard.ngrok.com/get-started/your-authtoken](https://dashboard.ngrok.com/get-started/your-authtoken).
3. Put both in `config.json` and restart the program:

```json
"tunnel": { "mode": "ngrok", "domain": "your-name.ngrok-free.dev", "authtoken": "..." }
```

**Temporary address, no account (`"mode": "quick"`, the default).** A free Cloudflare quick tunnel. It survives a restart of the program, but its address **changes whenever the computer sleeps, restarts or loses its connection for a while**. The program notices, opens a new one and prints it; you then have to replace the connector in claude.ai.

Any other tunnel with a fixed address works too: `{ "mode": "command", "command": ["program", "argument"], "url": "https://your-address" }`.

The current address is always in `state/address.txt`.

## Good to know

- It drives the websites like a person would. If ChatGPT or Gemini change their pages, it may need an update. Their terms may restrict automated use; that is your call.
- Untick remote debugging in Edge when you are not using it.
- Edge gives windows in the background the lowest priority, so they freeze when other programs use the whole processor. While an image is being made, the program keeps the one Edge process that shows its own page at normal priority, and puts it back afterwards.
- Problems are written to `state/server.log`.

## Development

`npm test` runs everything, including the website drivers against fake copies of both sites in a blank headless Edge.

How an image gets into a design: the tool returns it as an MCP `image` result, claude.ai saves that as a file for Claude, Claude copies the file to `/mnt/user-data/outputs` and uploads it as a design asset. Designs cannot load images from other websites, which is why there is no plain link.

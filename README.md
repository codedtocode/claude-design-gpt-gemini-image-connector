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
| `tunnel` | See below. |

## The address

By default the program opens a free Cloudflare quick tunnel. Its address stays the same when you restart the program, but **changes when the computer restarts**, and then you have to replace the connector in claude.ai.

For a permanent address, use your own tunnel, for example a free ngrok account with its fixed domain:

```json
"tunnel": { "mode": "command", "command": ["ngrok", "http", "8787", "--url", "https://your-name.ngrok-free.app"], "url": "https://your-name.ngrok-free.app" }
```

## Good to know

- It drives the websites like a person would. If ChatGPT or Gemini change their pages, it may need an update. Their terms may restrict automated use; that is your call.
- Untick remote debugging in Edge when you are not using it.
- Problems are written to `state/server.log`.

## Development

`npm test` runs everything, including the website drivers against fake copies of both sites in a blank headless Edge. `spike/NOTES.md` has the findings that led to this design.

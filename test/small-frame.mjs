import sharp from 'sharp';
// A quick stand-in for a generated frame: brown border, brass corners, navy centre, magenta background.
const corners = [[30, 30], [230, 30], [30, 230], [230, 230]].map(([x, y]) => `<rect x="${x}" y="${y}" width="40" height="40" fill="#d0a040"/>`).join('');
export const smallFrame = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#FF00FF"/><rect x="30" y="30" width="240" height="240" fill="#6b4a2f"/><rect x="50" y="50" width="200" height="200" fill="#1b2233"/>${corners}</svg>`)).png().toBuffer();

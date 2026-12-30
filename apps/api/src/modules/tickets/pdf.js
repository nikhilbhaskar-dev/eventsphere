import QRCode from 'qrcode';

const PAGE = { size: 'A5', margin: 40 };
const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

export const formatEventTime = (date) => `${dateTime.format(new Date(date))} IST`;

/**
 * One page per ticket.
 * Known limit: the built-in PDF font has Latin letters only, so a Hindi title
 * would be unreadable here. The website shows every script.
 * @param {{ title: string, venue: string, startsAt: Date, tickets: { code: string, seat: string }[] }} order
 * @returns {Promise<Buffer>}
 */
export async function createTicketPdf({ title, venue, startsAt, tickets }) {
  const { default: PDFDocument } = await import('pdfkit'); // slow to load, so not at startup
  const doc = new PDFDocument({ ...PAGE, autoFirstPage: false, info: { Title: `Tickets for ${title}` } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  for (const ticket of tickets) {
    const qr = await QRCode.toBuffer(ticket.code, { errorCorrectionLevel: 'M', margin: 2, width: 600 });
    doc.addPage(PAGE).fillColor('#123c33');
    doc.font('Helvetica-Bold').fontSize(22).text(title);
    doc.moveDown(0.5).font('Helvetica').fontSize(12).text(formatEventTime(startsAt)).text(venue);
    doc.moveDown(1).font('Helvetica-Bold').fontSize(16).text(ticket.seat);
    doc.moveDown(1).image(qr, { width: 220 });
    doc.moveDown(1).font('Helvetica').fontSize(10).text('Show this code at the gate. It works once.');
  }
  doc.end();
  return done;
}

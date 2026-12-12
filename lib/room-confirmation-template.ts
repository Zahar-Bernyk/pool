import { categoryById } from './rooms';

export type RoomConfirmation = {
  code: string;
  name: string;
  room: number;
  category: string;
  check_in: string;
  check_out: string;
  nights: number;
  guests: number;
  extra_bed: boolean;
  amount: number;
};

const address = 'с. Підгірці, вул. Лесі Українки, 4В';
const phone = '+380 97 030 53 01';
const map = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent('Підгорецький Маєток, ' + address);
const dateFormat = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const currency = new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'UAH', minimumFractionDigits: 0 });
const font = 'Arial,Helvetica,sans-serif';
const serif = "Georgia,'Times New Roman',serif";

function esc(value: string | number) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function renderRoomConfirmation(booking: RoomConfirmation) {
  const arrive = dateFormat.format(new Date(booking.check_in + 'T12:00:00Z'));
  const depart = dateFormat.format(new Date(booking.check_out + 'T12:00:00Z'));
  const room = `${categoryById(booking.category)?.title || 'Номер'} · №${booking.room}`;
  const paid = currency.format(booking.amount);
  const subject = `Ваше бронювання підтверджено · ${booking.code}`;
  const rows = [
    ['Гість', booking.name],
    ['Номер', room],
    ['Гостей', booking.guests],
    ['Ночей', booking.nights],
    ...(booking.extra_bed ? [['Додаткове ліжко', 'Так']] : []),
  ];
  const details = rows.map(([label,value])=>`<tr><td width="40%" style="padding:8px 16px 8px 0;color:#625f58;font-size:14px;vertical-align:top">${esc(label)}</td><td style="padding:8px 0;color:#211e18;font-size:14px;font-weight:bold;overflow-wrap:anywhere">${esc(value)}</td></tr>`).join('');
  const dates = (label:string,value:string,time:string) => `<td valign="top" width="50%" style="padding:14px 9px;color:#211e18">
    <div style="color:#625f58;font-size:11px;letter-spacing:1.5px;text-transform:uppercase">${label}</div>
    <div style="font-family:${serif};font-size:17px;line-height:1.35;margin:5px 0">${esc(value)}</div>
    <div style="color:#625f58;font-size:13px">${time}</div>
  </td>`;
  const html = `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f2ed;color:#211e18;font-family:${font};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">Оплату отримано. Код ${esc(booking.code)} · заїзд ${esc(arrive)}.</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f5f2ed"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:560px;border:1px solid #e6dfd3;border-radius:16px">
<tr><td align="center" bgcolor="#231f19" style="padding:32px 22px 29px;color:#ffffff;border-radius:15px 15px 0 0">
  <div style="font-size:11px;letter-spacing:2px;color:#e4cfaf;margin-bottom:10px">ГОТЕЛЬ · ПІДГІРЦІ</div>
  <div style="font-family:${serif};font-size:28px;line-height:1.2">Підгорецький Маєток</div>
</td></tr>
<tr><td style="padding:26px 23px 0">
  <div style="font-size:12px;letter-spacing:1.5px;font-weight:bold;color:#355c46">ОПЛАТУ ОТРИМАНО</div>
  <h1 style="font-family:${serif};font-size:28px;line-height:1.2;font-weight:normal;margin:9px 0 11px;color:#211e18">Бронювання підтверджено</h1>
  <p style="font-size:15px;line-height:1.55;margin:0 0 20px;color:#504d45">Дякуємо, що обрали наш готель. Збережіть цей лист і покажіть код бронювання на рецепції.</p>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f6f2ec" style="border-radius:12px;border:1px solid #e7decf">
    <tr><td colspan="2" align="center" style="padding:18px 12px 14px;border-bottom:1px solid #e7decf">
      <div style="color:#625f58;font-size:11px;letter-spacing:1.5px;text-transform:uppercase">Код бронювання</div>
      <div style="margin-top:5px;font-family:${serif};font-size:29px;letter-spacing:2px;color:#211e18">${esc(booking.code)}</div>
    </td></tr>
    <tr>${dates('Заїзд',arrive,'з 14:00')}${dates('Виїзд',depart,'до 12:00')}</tr>
  </table>
</td></tr>
<tr><td style="padding:14px 23px 0">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${details}
  <tr><td style="padding:13px 0;border-top:1px solid #e7decf;font-size:14px;font-weight:bold">Сплачено</td>
    <td style="padding:13px 0;border-top:1px solid #e7decf;font-family:${serif};font-size:23px;color:#355c46">${esc(paid)}</td></tr></table>
</td></tr>
<tr><td style="padding:14px 23px 24px;color:#504d45;font-size:14px;line-height:1.6">
  <a href="${esc(map)}" style="display:inline-block;padding:11px 16px;background:#231f19;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:7px">Прокласти маршрут</a>
  <p style="margin:14px 0 0">${esc(address)}<br>Рецепція <a href="tel:+380970305301" style="color:#211e18">${esc(phone)}</a></p>
</td></tr>
<tr><td align="center" style="border-top:1px solid #e7decf;padding:16px 14px;color:#625f58;font-size:12px">
  ${'Підгорецький Маєток · '}<a href="https://www.pidgoretskyymaietok.com/" style="color:#625f58">pidgoretskyymaietok.com</a>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
  const text = [
    'Підгорецький Маєток','Бронювання підтверджено. Оплату отримано.','',
    `Код бронювання: ${booking.code}`, `Заїзд: ${arrive}, з 14:00`, `Виїзд: ${depart}, до 12:00`, '',
    ...rows.map(([label,value])=>`${label}: ${value}`), `Сплачено: ${paid}`,'',
    'Покажіть код бронювання на рецепції.', address, `Рецепція: ${phone}`, `Маршрут: ${map}`,
  ].join('\n');
  return { subject, html, text };
}

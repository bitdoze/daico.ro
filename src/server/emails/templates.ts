/**
 * Romanian transactional emails. Each returns subject, HTML and plain text.
 * Inline styles are required by mail clients (CSP does not apply to email).
 */
import { formatDateTime, formatLei } from "../../shared/format";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "../../shared/labels";
import type { ShopSettings } from "../services/settings";

export type Mail = { subject: string; html: string; text: string };

export type MailOrder = {
	number: number;
	total: number;
	itemsTotal: number;
	discountTotal: number;
	shippingTotal: number;
	paymentMethod: PaymentMethod;
	shipping: { name: string; phone: string; county: string; city: string; street: string; postalCode: string };
};
export type MailItem = { name: string; size: string; color: string; qty: number; unitPrice: number };

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

type Block = { p: string } | { button: { label: string; href: string } } | { list: string[] } | { small: string };

function render(shop: Pick<ShopSettings, "company">, subject: string, heading: string, blocks: Block[]): Mail {
	const c = shop.company;
	const company = [c.name, c.cui && `CUI ${c.cui}`, c.regCom, c.address, c.phone, c.email].filter(Boolean).join(" · ");
	const html = blocks
		.map((b) => {
			if ("p" in b) return `<p style="margin:0 0 14px;line-height:1.6">${escapeHtml(b.p).replace(/\n/g, "<br>")}</p>`;
			if ("small" in b)
				return `<p style="margin:18px 0 0;font-size:12px;line-height:1.55;color:#5f5f5a;white-space:pre-wrap">${escapeHtml(b.small)}</p>`;
			if ("list" in b)
				return `<ul style="margin:0 0 14px;padding-left:18px;line-height:1.6">${b.list.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`;
			return `<p style="margin:20px 0"><a href="${escapeHtml(b.button.href)}" style="background:#141414;color:#ffffff;text-decoration:none;padding:13px 22px;border-radius:4px;display:inline-block;font-weight:600">${escapeHtml(b.button.label)}</a></p>`;
		})
		.join("");
	const text = blocks
		.map((b) => {
			if ("p" in b) return b.p;
			if ("small" in b) return b.small;
			if ("list" in b) return b.list.map((i) => `- ${i}`).join("\n");
			return `${b.button.label}: ${b.button.href}`;
		})
		.join("\n\n");
	return {
		subject,
		html: `<!doctype html><html lang="ro"><body style="margin:0;background:#f2f2f0;font-family:Helvetica,Arial,sans-serif;color:#141414"><div style="max-width:560px;margin:0 auto;padding:28px 16px"><div style="font-size:24px;font-weight:800;letter-spacing:-0.02em;margin:0 0 16px">daico</div><div style="background:#ffffff;border-radius:6px;padding:28px"><h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(heading)}</h1>${html}</div><p style="font-size:12px;color:#5f5f5a;line-height:1.5">${escapeHtml(company)}</p></div></body></html>`,
		text: `${heading}\n\n${text}\n\n${company}`,
	};
}

const itemLine = (i: MailItem) =>
	`${i.qty} × ${i.name}${[i.color, i.size && `mărimea ${i.size}`].filter(Boolean).map((v) => `, ${v}`).join("")} — ${formatLei(i.unitPrice * i.qty)}`;

function totalsLines(o: MailOrder): string[] {
	return [
		`Produse: ${formatLei(o.itemsTotal)}`,
		...(o.discountTotal ? [`Reducere: -${formatLei(o.discountTotal)}`] : []),
		`Livrare: ${o.shippingTotal ? formatLei(o.shippingTotal) : "gratuită"}`,
		`Total: ${formatLei(o.total)}`,
		`Plată: ${PAYMENT_METHOD_LABEL[o.paymentMethod]}`,
	];
}

const addressLine = (a: MailOrder["shipping"]) =>
	`${a.name}, ${a.phone}\n${a.street}, ${a.city}, ${a.county}${a.postalCode ? `, ${a.postalCode}` : ""}`;

export function verifyEmail(shop: ShopSettings, url: string): Mail {
	return render(shop, "Confirmă adresa de email", "Confirmă adresa de email", [
		{ p: "Apasă butonul ca să activezi contul daico. Linkul expiră într-o oră." },
		{ button: { label: "Confirmă emailul", href: url } },
		{ p: "Dacă nu ai creat tu contul, ignoră mesajul." },
	]);
}

export function resetPassword(shop: ShopSettings, url: string): Mail {
	return render(shop, "Resetare parolă", "Setează o parolă nouă", [
		{ p: "Ai cerut resetarea parolei. Linkul este valabil o oră." },
		{ button: { label: "Alege parola nouă", href: url } },
		{ p: "Dacă nu ai cerut tu, parola rămâne neschimbată." },
	]);
}

export function orderConfirmation(
	shop: ShopSettings,
	order: MailOrder,
	items: MailItem[],
	links: { view: string; withdraw: string },
	terms: { version: string; text: string },
): Mail {
	const transfer: Block[] =
		order.paymentMethod === "transfer"
			? [
					{
						p: `Te rugăm să faci transferul în ${shop.checkout.transferDays} zile:\nBeneficiar: ${shop.company.name}\nIBAN: ${shop.company.iban} (${shop.company.bank})\nSumă: ${formatLei(order.total)}\nDetalii: comanda ${order.number}`,
					},
				]
			: [];
	return render(shop, `Comanda ${order.number} a fost primită`, `Mulțumim! Comanda ${order.number} a fost primită`, [
		{ list: items.map(itemLine) },
		{ p: totalsLines(order).join("\n") },
		{ p: `Livrare la:\n${addressLine(order.shipping)}\nTermen estimat: ${shop.shipping.estimate}.` },
		...transfer,
		{ button: { label: "Vezi comanda", href: links.view } },
		{
			p: `Ai 14 zile de la primire să te retragi din contract, fără să dai un motiv. Poți folosi funcția online: ${links.withdraw}`,
		},
		{ small: `Condițiile aplicabile acestei comenzi (versiunea ${terms.version}):\n\n${terms.text}` },
	]);
}

export function orderShipped(shop: ShopSettings, order: MailOrder, courier: string, awb: string, view: string): Mail {
	return render(shop, `Comanda ${order.number} a plecat spre tine`, "Comanda ta a fost expediată", [
		{ p: `Curier: ${courier}\nAWB: ${awb}` },
		...(order.paymentMethod === "ramburs" ? [{ p: `De plată la livrare: ${formatLei(order.total)}.` }] : []),
		{ button: { label: "Urmărește comanda", href: view } },
	]);
}

export function orderCancelled(shop: ShopSettings, order: MailOrder, reason: string): Mail {
	return render(shop, `Comanda ${order.number} a fost anulată`, `Comanda ${order.number} a fost anulată`, [
		{ p: reason },
		{ p: "Dacă ai plătit deja, îți returnăm banii și te anunțăm când rambursarea este făcută." },
	]);
}

export function orderModified(shop: ShopSettings, order: MailOrder, items: MailItem[], view: string): Mail {
	return render(shop, `Comanda ${order.number} a fost modificată`, "Comanda ta a fost actualizată", [
		{ list: items.map(itemLine) },
		{ p: totalsLines(order).join("\n") },
		{ p: `Livrare la:\n${addressLine(order.shipping)}` },
		{ button: { label: "Vezi comanda", href: view } },
	]);
}

export function paymentReceived(shop: ShopSettings, order: MailOrder, view: string): Mail {
	return render(shop, `Am primit plata pentru comanda ${order.number}`, "Plata a fost primită", [
		{ p: `Am înregistrat ${formatLei(order.total)}. Pregătim coletul.` },
		{ button: { label: "Vezi comanda", href: view } },
	]);
}

export function withdrawalConfirmation(
	shop: ShopSettings,
	data: { orderNumber: number; name: string; email: string; reason: string; items: string[]; at: number },
): Mail {
	return render(shop, `Confirmare retragere — comanda ${data.orderNumber}`, "Am primit cererea de retragere", [
		{ p: `Data și ora primirii: ${formatDateTime(data.at)} (ora României).` },
		{
			p: `Declarație: Mă retrag din contractul pentru comanda ${data.orderNumber}.\nNume: ${data.name}\nEmail: ${data.email}${data.reason ? `\nMotiv: ${data.reason}` : ""}`,
		},
		{ list: data.items },
		{
			p: `Trimite produsele în maximum 14 zile${shop.returns.address ? ` la: ${shop.returns.address}` : ""}. Returnăm banii în cel mult 14 zile de la această dată; putem aștepta primirea produselor sau dovada expedierii.`,
		},
	]);
}

export function refundDone(shop: ShopSettings, orderNumber: number, amount: number, method: string): Mail {
	return render(shop, `Rambursare pentru comanda ${orderNumber}`, "Am făcut rambursarea", [
		{ p: `Suma: ${formatLei(amount)}, prin ${method}. Poate dura câteva zile până apare în cont.` },
	]);
}

export function exchangeCreated(shop: ShopSettings, orderNumber: number, newNumber: number, item: MailItem, until: string): Mail {
	return render(shop, `Schimb de mărime — comanda ${orderNumber}`, "Am rezervat mărimea nouă", [
		{ p: `Comanda de schimb ${newNumber}:` },
		{ list: [itemLine(item)] },
		{ p: `Trimite produsul vechi până la ${until}. După această dată rezervarea expiră.` },
		...(shop.returns.address ? [{ p: `Adresa de retur: ${shop.returns.address}` }] : []),
	]);
}

export function adminNewOrder(shop: ShopSettings, order: MailOrder, items: MailItem[], url: string): Mail {
	const phone = shop.checkout.phoneConfirmAbove !== null && order.total > shop.checkout.phoneConfirmAbove;
	return render(shop, `Comandă nouă ${order.number} — ${formatLei(order.total)}`, `Comandă nouă ${order.number}`, [
		...(phone ? [{ p: "Sumă mare: confirmă comanda telefonic înainte de expediere." }] : []),
		{ list: items.map(itemLine) },
		{ p: `${totalsLines(order).join("\n")}\n\n${addressLine(order.shipping)}` },
		{ button: { label: "Deschide în admin", href: url } },
	]);
}

export function adminNotice(shop: ShopSettings, subject: string, lines: string[], url?: string): Mail {
	return render(shop, subject, subject, [
		{ list: lines },
		...(url ? [{ button: { label: "Deschide în admin", href: url } }] : []),
	]);
}

export function contactMessage(shop: ShopSettings, data: { name: string; email: string; message: string }): Mail {
	return render(shop, `Mesaj de pe site de la ${data.name}`, "Mesaj nou din formularul de contact", [
		{ p: `Nume: ${data.name}\nEmail: ${data.email}` },
		{ p: data.message },
	]);
}

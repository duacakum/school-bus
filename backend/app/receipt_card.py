from html import escape

STATUS_TITLES = {
    ("unpaid", "pending"): "Ожидает счёт",
    ("paid", "cooking"): "Оплачен · готовится",
    ("paid", "ready"): "Готов к выдаче",
    ("rejected", "cancelled"): "Оплата отклонена",
    ("out_of_stock", "out_of_stock"): "Нет в наличии",
}


def _fmt_num(val) -> str:
    if isinstance(val, float) and not val.is_integer():
        return f"{val:g}"
    return f"{int(round(val)):,}".replace(",", " ")


def _payment_badge(order: dict) -> str:
    pay = (order.get("payment_status") or "").lower()
    status = (order.get("status") or "").lower()
    if status == "out_of_stock":
        return "⚠️ НЕТ В НАЛИЧИИ"
    if pay in ("paid", "confirmed") or status == "paid":
        return "🟢 ОПЛАЧЕНО"
    if pay in ("rejected", "failed", "canceled", "cancelled"):
        return "🔴 НЕ ОПЛАЧЕНО · ОТКЛОНЕНО"
    return "🔴 НЕ ОПЛАЧЕНО"


def format_receipt_card(order: dict, items: list[dict], compact: bool = False) -> str:
    invoice = str(order.get("invoice", ""))
    shop = str(order.get("shop_name", ""))
    status = STATUS_TITLES.get(
        (order.get("payment_status", ""), order.get("status", "")),
        str(order.get("status", "Новый")),
    )
    total_str = f"{int(round(float(order.get('total') or 0))):,}".replace(",", " ") + " KZT"

    if compact:
        return (
            f"<pre>{escape(invoice)}  ·  {escape(status)}\n"
            f"{escape(shop)}  ·  {escape(total_str)}</pre>\n"
            f"Клиент: <code>{escape(str((order.get('phone') or order.get('customer_phone') or '—')))}</code>"
        )

    name_w, qty_w, sum_w = 12, 7, 7
    rule = "-" * 28
    header = f"{'Позиция':<{name_w}} {'Кол-во':<{qty_w}} {'Сумма':>{sum_w}}"

    rows = []
    for it in items:
        title = str(it.get("title", ""))[:name_w]
        qty_txt = f"{_fmt_num(it.get('qty', 0))} {it.get('unit', '')}".strip()[:qty_w]
        line_sum = int(round(float(it.get("price") or 0) * float(it.get("qty") or 0)))
        sum_txt = f"{line_sum:,}".replace(",", " ")[:sum_w]
        rows.append(f"{title:<{name_w}} {qty_txt:<{qty_w}} {sum_txt:>{sum_w}}")

    total_line = f"{'ИТОГО':<14} {total_str:>13}"

    pre_block = "\n".join([
        f"{invoice}  ·  {status}",
        shop,
        rule,
        header,
        *rows,
        rule,
        total_line,
    ])

    badge = _payment_badge(order)
    lines = [
        f"<b>{escape(badge)}</b>",
        f"<pre>{escape(pre_block)}</pre>",
        f"Клиент: <code>{escape(str((order.get('phone') or order.get('customer_phone') or '—')))}</code>",
        f"Адрес:  {escape(str(order.get('address', '')))}",
    ]
    if order.get("comment"):
        lines.append(f"Коммент: {escape(str(order['comment']))}")
    if order.get("kaspi_phone"):
        lines.append(f"Счёт/Kaspi: <code>{escape(str(order['kaspi_phone']))}</code>")

    return "\n".join(lines)

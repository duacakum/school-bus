import React, { useEffect, useMemo, useState } from "react";
import {
  createOrder,
  getOrder,
  getShopProducts,
  getShops,
  type CreateOrderResponse,
  type OrderStatusResponse,
  type ProductItem,
  type ShopItem,
} from "./api";

interface Props {
  customerToken?: string | null;
  onClose?: () => void;
}

const STORAGE_KEY = "last_order_id";

function mapStep(status?: string, paymentStatus?: string) {
  if (paymentStatus === "rejected" || status === "payment_rejected") {
    return { idx: 2, label: "Оплата отклонена", tone: "#ff6b6b" };
  }
  if (status === "out_of_stock") {
    return { idx: 2, label: "Нет в наличии", tone: "#ffb020" };
  }
  if (paymentStatus === "paid" || status === "paid") {
    return { idx: 3, label: "Оплачен · готовится", tone: "#38d996" };
  }
  if (status === "awaiting_payment") {
    return { idx: 1, label: "Ожидает подтверждения", tone: "#ff7a00" };
  }
  return { idx: 0, label: status || "Создан", tone: "#bdbdbd" };
}

export const OrderCheckout: React.FC<Props> = ({ customerToken, onClose }) => {
  const [shops, setShops] = useState<ShopItem[]>([]);
  const [shopId, setShopId] = useState<number | null>(null);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [qtyMap, setQtyMap] = useState<Record<number, number>>({});
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [orderInfo, setOrderInfo] = useState<OrderStatusResponse | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(false);

  const refreshOrder = async (id: number) => {
    setLoadingOrder(true);
    try {
      const res = await getOrder(id);
      if (res.ok) setOrderInfo(res);
    } catch {
      // не ломаем UI при сетевом сбое
    } finally {
      setLoadingOrder(false);
    }
  };

  useEffect(() => {
    getShops()
      .then((res) => {
        setShops(res.shops || []);
        if (res.shops?.length) setShopId(res.shops[0].id);
      })
      .catch((e) => setError(String(e)));

    const saved = Number(localStorage.getItem(STORAGE_KEY) || "0");
    if (saved > 0) refreshOrder(saved);
  }, []);

  useEffect(() => {
    if (!shopId) return;
    setQtyMap({});
    getShopProducts(shopId)
      .then((res) => setProducts(res.products || []))
      .catch((e) => setError(String(e)));
  }, [shopId]);

  useEffect(() => {
    if (!orderInfo?.order_id) return;
    const isFinal =
      orderInfo.payment_status === "paid" ||
      orderInfo.payment_status === "rejected" ||
      orderInfo.status === "out_of_stock";
    if (isFinal) return;
    const t = window.setInterval(() => refreshOrder(orderInfo.order_id), 9000);
    return () => window.clearInterval(t);
  }, [orderInfo?.order_id, orderInfo?.status, orderInfo?.payment_status]);

  const activeShop = useMemo(
    () => shops.find((s) => s.id === shopId) || null,
    [shops, shopId]
  );

  const selectedCount = useMemo(
    () => Object.values(qtyMap).reduce((a, b) => a + (b > 0 ? b : 0), 0),
    [qtyMap]
  );

  const totalKzt = useMemo(
    () =>
      products.reduce(
        (sum, p) => sum + (qtyMap[p.id] || 0) * p.price_kzt,
        0
      ),
    [products, qtyMap]
  );

  const setQty = (id: number, delta: number) => {
    setQtyMap((prev) => ({ ...prev, [id]: Math.max(0, (prev[id] || 0) + delta) }));
  };

  const copyRequisites = async () => {
    const val = orderInfo?.kaspi_phone || activeShop?.kaspi_phone || phone;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // игнорируем
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!shopId) return;
    const items = Object.entries(qtyMap)
      .filter(([, qty]) => qty > 0)
      .map(([product_id, qty]) => ({ product_id: Number(product_id), qty }));
    if (!items.length) {
      setError("Выберите хотя бы один товар.");
      return;
    }
    if (!phone.trim() || !address.trim()) {
      setError("Укажите телефон для счёта и адрес доставки.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res: CreateOrderResponse = await createOrder({
        shop_id: shopId,
        customer_token: customerToken || null,
        customer_phone: phone.trim(),
        address: address.trim(),
        payment_note: note.trim() || null,
        items,
      });
      const orderId = res.order_id ?? res.id;
      if (!res.ok || !orderId) {
        setError(res.error || "Не удалось оформить заказ.");
        return;
      }
      localStorage.setItem(STORAGE_KEY, String(orderId));
      setOrderInfo({
        ok: true,
        order_id: typeof orderId === 'number' ? orderId : Number(orderId) || 0,
        invoice: `INV-${res.order_id ?? res.id ?? ""}`,
        status: res.status || "awaiting_payment",
        payment_status: res.payment_status || "unpaid",
        total_kzt: res.total_kzt ?? totalKzt,
        address: address.trim(),
        payment_note: note.trim() || null,
        customer_phone: phone.trim(),
        shop_name: res.payment?.shop_name || activeShop?.name || "",
        kaspi_phone: res.payment?.kaspi_phone || activeShop?.kaspi_phone || null,
        payment_url: res.payment?.payment_url || null,
      });
      setQtyMap({});
        const createdId = res.order_id ?? res.id;
        if (createdId) {
          try {
            const numericId = typeof createdId === 'number' ? createdId : Number(createdId);
            if (Number.isFinite(numericId) && numericId > 0) {
              await refreshOrder(numericId);
            }
          } catch (_) {
            // не затираем успешное оформление заказа
          }
        }
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const card: React.CSSProperties = {
    background: "#0a0a0a",
    border: "1px solid #222",
    borderRadius: 16,
    padding: 16,
    display: "flex",
    flexDirection: "column",
    gap: 12,
  };

  const input: React.CSSProperties = {
    background: "#121212",
    color: "#f4f1ec",
    border: "1px solid #2a2a2a",
    borderRadius: 12,
    padding: "10px 12px",
    fontSize: 14,
    width: "100%",
    boxSizing: "border-box",
  };

  const step = mapStep(orderInfo?.status, orderInfo?.payment_status);

  return (
    <div style={{ minHeight: "100vh", background: "#000", color: "#f4f1ec", padding: "36px 16px 40px" }}>
      <div style={{ maxWidth: 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, color: "#ff7a00", letterSpacing: "0.08em", textTransform: "uppercase" }}>
              Быстрый заказ
            </div>
            <h1 style={{ margin: 0, fontSize: 22 }}>Витрина и статус оплаты</h1>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>

                  {orderInfo && (
              <span style={{ border: "1px solid #ff7a00", color: "#ff7a00", borderRadius: 999, padding: "5px 12px", fontSize: 13 }}>
                {orderInfo.invoice} · {step.label}
              </span>
                  )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                style={{ background: "#141414", color: "#f4f1ec", border: "1px solid #333", borderRadius: 10, padding: "7px 12px" }}
              >
                Закрыть
              </button>
            )}
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 }}
        >
          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>1. Магазин и товары</strong>
              <span style={{ fontSize: 12, color: "#9e9e9e" }}>Позиций: {selectedCount}</span>
            </div>

            <select value={shopId ?? ""} onChange={(e) => setShopId(Number(e.target.value))} style={input}>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            {activeShop?.kaspi_phone && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#111", borderRadius: 12, padding: "9px 12px", fontSize: 13 }}>
                <span>Kaspi / счёт: <strong style={{ color: "#ff7a00" }}>{activeShop.kaspi_phone}</strong></span>
                <button type="button" onClick={copyRequisites} style={{ background: "#1d1d1d", color: "#f4f1ec", border: "1px solid #333", borderRadius: 8, padding: "4px 9px", fontSize: 12 }}>
                  {copied ? "Скопировано" : "Копировать"}
                </button>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {products.map((p) => {
                const q = qtyMap[p.id] || 0;
                return (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "10px 12px",
                      borderRadius: 12,
                      background: q > 0 ? "#14100c" : "#0f0f0f",
                      border: q > 0 ? "1px solid #ff7a00" : "1px solid #1e1e1e",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: "#9e9e9e" }}>
                        {p.price_kzt} KZT {p.unit ? `/ ${p.unit}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <button type="button" onClick={() => setQty(p.id, -1)} style={{ width: 30, height: 30, borderRadius: 8, border: "1px solid #333", background: "#161616", color: "#fff" }}>-</button>
                      <span style={{ minWidth: 20, textAlign: "center", fontWeight: 700 }}>{q}</span>
                      <button type="button" onClick={() => setQty(p.id, 1)} style={{ width: 30, height: 30, borderRadius: 8, border: "1px solid #ff7a00", background: "#ff7a00", color: "#000", fontWeight: 700 }}>+</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={card}>
            <strong>2. Доставка и оплата</strong>
            <input placeholder="Телефон клиента / для выставления счёта *" value={phone} onChange={(e) => setPhone(e.target.value)} style={input} />
            <input placeholder="Адрес доставки *" value={address} onChange={(e) => setAddress(e.target.value)} style={input} />
            <textarea placeholder="Уточнения: подъезд, домофон, этаж, комментарий" value={note} onChange={(e) => setNote(e.target.value)} rows={3} style={input} />

            <div style={{ marginTop: "auto", paddingTop: 8, borderTop: "1px solid #1f1f1f", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ color: "#bdbdbd" }}>Итого к оплате</span>
              <strong style={{ fontSize: 20, color: "#ff7a00" }}>{totalKzt} KZT</strong>
            </div>

            {error && <div style={{ color: "#ff6b6b", fontSize: 13 }}>{error}</div>}

            <button
              type="submit"
              disabled={submitting}
              style={{
                background: "#ff7a00",
                color: "#000",
                fontWeight: 700,
                border: 0,
                borderRadius: 12,
                padding: 13,
                fontSize: 15,
                cursor: "pointer",
              }}
            >
              {submitting ? "Отправка..." : `Оформить заказ · ${totalKzt} KZT`}
            </button>
          </div>
        </form>

        {orderInfo && (
          <div style={{ ...card, borderColor: step.tone }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <div>
                <strong style={{ fontSize: 16 }}>Статус заказа #{orderInfo.order_id} ({orderInfo.invoice})</strong>
                <div style={{ fontSize: 13, color: "#bdbdbd" }}>
                  {orderInfo.shop_name} · {orderInfo.total_kzt} KZT · {orderInfo.address}
                </div>
              </div>
              <button
                type="button"
                onClick={() => refreshOrder(orderInfo.order_id)}
                disabled={loadingOrder}
                style={{ background: "#141414", color: "#f4f1ec", border: "1px solid #333", borderRadius: 10, padding: "7px 12px" }}
              >
                {loadingOrder ? "Обновляю..." : "Обновить статус"}
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
              {["Создан", "На проверке", "Решение кассы", "Готов / оплачен"].map((title, i) => (
                <div
                  key={title}
                  style={{
                    padding: "9px 10px",
                    borderRadius: 10,
                    background: i <= step.idx ? "#15120f" : "#0e0e0e",
                    border: i === step.idx ? `1px solid ${step.tone}` : "1px solid #222",
                    fontSize: 12,
                    color: i <= step.idx ? "#f4f1ec" : "#777",
                  }}
                >
                  {i + 1}. {title}
                </div>
              ))}
            </div>

            <div style={{ fontSize: 13, color: step.tone, fontWeight: 600 }}>
              Текущее состояние: {step.label}
            {orderInfo.payment_status !== "paid" && orderInfo.payment_status !== "rejected" && orderInfo.status !== "out_of_stock" && (<div style={{ fontSize: 13, color: "#bdbdbd" }}>Ожидайте удалённый счёт на оплату — после оплаты заказ сразу пойдёт в работу.</div>)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

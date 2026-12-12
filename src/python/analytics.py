"""Read an MVP snapshot and return rule-based analytics as JSON."""

import json
import sys
from collections import Counter, defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP, localcontext
from operator import itemgetter
from statistics import median


CENT = Decimal("0.01")
ZERO = Decimal(0)
MIN_SUGGESTION_SALES = 3
REPORT_ROW_LIMIT = 10


def decimal_value(value):
    number = Decimal(str(value))
    if not number.is_finite():
        raise ValueError("El valor decimal debe ser finito.")
    return number


def transaction_cop(record):
    if "amountCopExact" in record:
        return decimal_value(record["amountCopExact"])
    quantity = decimal_value(record["quantity"])
    unit_price = decimal_value(record["unitPrice"])
    discount = decimal_value(record.get("discount", "0"))
    if quantity <= 0 or unit_price < 0 or not 0 <= discount <= 100:
        raise ValueError(f"Importe inválido en {record['id']}.")
    original = quantity * unit_price * (1 - discount / 100)
    if record["currency"] == "COP":
        return original
    if record["currency"] != "USD":
        raise ValueError(f"Moneda sin conversión en {record['id']}.")
    if record.get("rate") is None:
        raise ValueError(f"Falta la tasa histórica aplicada en {record['id']}.")
    rate = decimal_value(record["rate"])
    if rate <= 0:
        raise ValueError(f"Tasa histórica aplicada inválida en {record['id']}.")
    return original * rate


def pesos(amount):
    # Convención provisional: redondear el agregado, a dos decimales.
    return format(amount.quantize(CENT, rounding=ROUND_HALF_UP), "f")


def transaction_usd(record, cop, rates):
    rate = decimal_value(record["rate"]) if record["currency"] == "USD" else rates.get(record["date"])
    return cop / rate if rate else None


class UsdTotals:
    def __init__(self):
        self.total = ZERO
        self.converted = 0
        self.missing = 0

    def add(self, amount):
        if amount is None:
            self.missing += 1
        else:
            self.total += amount
            self.converted += 1

    def amount(self):
        return None if self.missing and not self.converted else pesos(self.total)

    def average(self):
        return pesos(self.total / self.converted) if self.converted else None


class GrossEstimate:
    def __init__(self):
        self.cost_cop = ZERO
        self.profit_cop = ZERO
        self.cost_usd = UsdTotals()
        self.profit_usd = UsdTotals()
        self.matched = 0
        self.without_cost = 0

    def add(self, record, cop, usd, rates, purchased_cop, purchased_units):
        if not purchased_units:
            self.without_cost += 1
            return
        cost = purchased_cop * decimal_value(record["quantity"]) / purchased_units
        cost_usd = transaction_usd(record, cost, rates)
        self.matched += 1
        self.cost_cop += cost
        self.profit_cop += cop - cost
        self.cost_usd.add(cost_usd)
        self.profit_usd.add(usd - cost_usd if usd is not None else None)

    def amounts(self):
        unavailable = self.without_cost and not self.matched
        return {
            "costOfSalesCop": None if unavailable else pesos(self.cost_cop),
            "costOfSalesUsd": None if unavailable else self.cost_usd.amount(),
            "grossProfitCop": None if unavailable else pesos(self.profit_cop),
            "grossProfitUsd": None if unavailable else self.profit_usd.amount(),
            "salesWithoutCost": self.without_cost,
            "estimateMissingTrm": self.cost_usd.missing,
        }


def estimate_gross_by_month(months, sales, purchases, rates):
    estimates = {month: GrossEstimate() for month in months}
    purchase_history = iter(sorted(purchases, key=itemgetter(0)))
    next_purchase = next(purchase_history, None)
    purchased_cop, purchased_units = defaultdict(Decimal), defaultdict(Decimal)
    for day, sale, cop, usd in sorted(sales, key=itemgetter(0)):
        while next_purchase is not None and next_purchase[0] <= day:
            _, product, amount, quantity = next_purchase
            purchased_cop[product] += amount
            purchased_units[product] += quantity
            next_purchase = next(purchase_history, None)
        product = sale["productId"]
        estimates[day[:7]].add(sale, cop, usd, rates, purchased_cop[product], purchased_units[product])
    return estimates


def quantity_text(amount):
    return format(amount.normalize(), "f")


def month_window(cutoff):
    last = cutoff.year * 12 + cutoff.month - 1
    return [f"{position // 12:04d}-{position % 12 + 1:02d}" for position in range(max(12, last - 5), last + 1)]


def confirmed_as_of(records, cutoff):
    for record in records:
        if record["status"] == "confirmed":
            operation_date = date.fromisoformat(record["date"])
            if operation_date <= cutoff:
                yield record, operation_date


def latest_inventory_snapshots(records, cutoff):
    latest = {}
    for record in records:
        if record.get("deletedAt"):
            continue
        snapshot_date = date.fromisoformat(record["date"])
        product = record["productId"]
        if snapshot_date <= cutoff and (product not in latest or snapshot_date >= latest[product][0]):
            quantity = decimal_value(record["quantity"])
            if quantity < 0:
                raise ValueError(f"Existencia inválida en {record['id']}.")
            latest[product] = (snapshot_date, quantity)
    return latest


def inventory_balances(state, cutoff):
    snapshots = latest_inventory_snapshots(state["stock"], cutoff)
    latest_dates = {product_id: day for product_id, (day, _) in snapshots.items()}
    totals = {kind: defaultdict(Decimal) for kind in ("purchases", "sales")}
    for kind, quantities in totals.items():
        for record, day in confirmed_as_of(state[kind], cutoff):
            product_id = record["productId"]
            if product_id in snapshots and day <= snapshots[product_id][0]:
                continue
            quantities[product_id] += decimal_value(record["quantity"])
            latest_dates[product_id] = max(day, latest_dates.get(product_id, day))

    balances = []
    for product in state["products"]:
        if product.get("deletedAt"):
            continue
        product_id = product["id"]
        base_date, base_quantity = snapshots.get(product_id, (None, ZERO))
        last_date = latest_dates.get(product_id)
        purchased = totals["purchases"][product_id]
        sold = totals["sales"][product_id]
        balances.append({
            "productId": product_id, "name": product["name"], "unit": product.get("unit"),
            "active": product.get("active", True), "date": last_date.isoformat() if last_date else None,
            "quantity": quantity_text(base_quantity + purchased - sold) if last_date else None,
            "baseDate": base_date.isoformat() if base_date else None,
            "baseQuantity": quantity_text(base_quantity) if base_date else None,
            "purchased": quantity_text(purchased), "sold": quantity_text(sold),
        })
    return balances


def intervals_between(sorted_dates):
    return [(later - earlier).days for earlier, later in zip(sorted_dates, sorted_dates[1:])]


def buyer_profile(client_id, history, total, cutoff, settings):
    observed_days = sorted({entry[1] for entry in history})
    intervals = intervals_between(observed_days)
    last = observed_days[-1] if observed_days else None
    elapsed = (cutoff - last).days if last else None
    current_year = sum(day.year == cutoff.year for _, day in history)
    if last is None:
        classification = "no_history"
    elif elapsed > settings["coldDays"]:
        classification = "cold"
    elif current_year >= settings["frequentMin"]:
        classification = "frequent"
    else:
        classification = "regular"
    return {
        "id": client_id,
        "lastPurchase": last.isoformat() if last else None,
        "daysSince": elapsed,
        "salesThisYear": current_year,
        "classification": classification,
        "averageInterval": sum(intervals) / len(intervals) if intervals else None,
        "totalCop": pesos(total),
    }


def recommendations(profiles, by_product, available, cutoff, products):
    suggestions = []
    follow_up_reasons = defaultdict(list)
    for client_id, profile in profiles.items():
        if profile["classification"] == "cold":
            follow_up_reasons[client_id].append(f"Última compra hace {profile['daysSince']} días.")

    for (client_id, product_id), history in sorted(by_product.items()):
        if client_id not in profiles or product_id not in products:
            continue
        if profiles[client_id]["classification"] == "cold" or len(history) < MIN_SUGGESTION_SALES:
            continue
        quantity_by_day = defaultdict(lambda: ZERO)
        for record, operation_date in history:
            quantity_by_day[operation_date] += decimal_value(record["quantity"])
        days = sorted(quantity_by_day)
        if len(days) < MIN_SUGGESTION_SALES:
            continue
        intervals = intervals_between(days)
        typical_interval = Decimal(str(median(intervals)))
        interval = int(typical_interval.to_integral_value(rounding=ROUND_HALF_UP))
        last_day = days[-1]
        expected = last_day + timedelta(days=interval)
        if expected < cutoff:
            product_name = products.get(product_id, product_id)
            follow_up_reasons[client_id].append(f"Compra estimada de {product_name} vencida el {expected.isoformat()}.")
            continue
        expected_quantity = median(quantity_by_day.values())
        stock = available.get(product_id)
        if stock is None:
            stock_status = "unknown"
        elif stock < expected_quantity:
            stock_status = "insufficient"
        else:
            stock_status = "sufficient"
        suggestions.append({
            "id": f"{client_id}:{product_id}:{last_day.isoformat()}:{expected.isoformat()}",
            "clientId": client_id,
            "productId": product_id,
            "quantity": quantity_text(expected_quantity),
            "expectedDate": expected.isoformat(),
            "lastDate": last_day.isoformat(),
            "salesCount": len(history),
            "intervalDays": interval,
            "stock": quantity_text(stock) if stock is not None else None,
            "stockStatus": stock_status,
            "reason": f"Mediana de {len(intervals)} intervalos y de las cantidades por fecha en {len(days)} días de compra del producto.",
        })

    follow_up = [
        {
            "clientId": client_id,
            "reason": " ".join(reasons),
            "lastPurchase": profiles[client_id]["lastPurchase"],
            "daysSince": profiles[client_id]["daysSince"],
        }
        for client_id, reasons in follow_up_reasons.items()
    ]
    suggestions.sort(key=lambda entry: (entry["expectedDate"], entry["id"]))
    follow_up.sort(key=lambda entry: (-entry["daysSince"], entry["clientId"]))
    return suggestions, follow_up


def report_groups(operations, name, key_for, label_for=str, include_id=False, limit=REPORT_ROW_LIMIT):
    groups = defaultdict(lambda: (0, ZERO))
    usd_groups = defaultdict(UsdTotals)
    for record, amount, usd in operations:
        key = key_for(record)
        count, total = groups[key]
        groups[key] = count + 1, total + amount
        usd_groups[key].add(usd)

    rows = [(key, label_for(key), count, total) for key, (count, total) in groups.items()]
    rows.sort(key=lambda row: (-row[3], row[1].casefold(), row[0]))
    cop_rows = [
        {"label": label, "count": count, "amountCop": pesos(total), **({"id": key} if include_id else {})}
        for key, label, count, total in rows[:limit]
    ]
    rows.sort(key=lambda row: (not usd_groups[row[0]].converted, -usd_groups[row[0]].total, row[1].casefold(), row[0]))
    usd_rows = [
        {"label": label, "count": count, "amountUsd": usd_groups[key].amount(), "missingTrm": usd_groups[key].missing,
         **({"id": key} if include_id else {})}
        for key, label, count, _ in rows[:limit]
    ]
    return {name: cop_rows, name + "Usd": usd_rows}


def transaction_report(operations, total, usd_total):
    usd = [record for record, _, _ in operations if record.get("currency") == "USD"]
    rates = [decimal_value(record["rate"]) for record in usd if record.get("rate") is not None]
    return {
        "averageCop": pesos(total / len(operations)) if operations else None,
        "averageUsd": usd_total.average(),
        "missingTrm": usd_total.missing,
        **report_groups(operations, "byCurrency", lambda record: record.get("currency") or "Sin moneda registrada", limit=None),
        "trm": {
            "usdCount": len(usd),
            "minRate": quantity_text(min(rates)) if rates else None,
            "maxRate": quantity_text(max(rates)) if rates else None,
        },
    }


def inventory_report(products, balances):
    ordered = sorted(products, key=lambda product_id: (products[product_id].casefold(), product_id))
    by_product = {row["productId"]: row for row in balances if row["quantity"] is not None}
    observed = [by_product[product_id] for product_id in ordered if product_id in by_product]
    missing = [product_id for product_id in ordered if product_id not in by_product]
    recent = sorted(observed, key=lambda row: row["date"], reverse=True)[:REPORT_ROW_LIMIT]
    return {
        "activeProducts": len(products),
        "observedProducts": len(observed),
        "zeroProducts": sum(decimal_value(row["quantity"]) == ZERO for row in observed),
        "negativeProducts": sum(decimal_value(row["quantity"]) < ZERO for row in observed),
        "missingProducts": len(missing),
        "recent": [
            {"id": row["productId"], "label": row["name"], "unit": row["unit"] or "Sin unidad registrada",
             "quantity": row["quantity"], "date": row["date"]}
            for row in recent
        ],
        "missing": [{"id": product_id, "label": products[product_id]} for product_id in missing[:REPORT_ROW_LIMIT]],
    }


def report_details(state, active_profiles, products, balances, sales, purchases, sales_cop, purchases_cop, sales_usd, purchases_usd):
    clients = {client["id"]: client for client in state["clients"]}
    catalog = {product["id"]: product for product in state["products"]}
    classifications = Counter(profile["classification"] for profile in active_profiles.values())
    return {
        "sales": {
            **transaction_report(sales, sales_cop, sales_usd),
            **report_groups(sales, "byClient", lambda record: record["clientId"],
                            lambda client_id: clients.get(client_id, {}).get("name") or client_id, include_id=True),
            **report_groups(sales, "byCity", lambda record: (clients.get(record["clientId"], {}).get("city") or "").strip()
                            or "Sin ciudad registrada"),
            **report_groups(sales, "byProduct", lambda record: record["productId"],
                            lambda product_id: catalog.get(product_id, {}).get("name") or product_id, include_id=True),
        },
        "purchases": {
            **transaction_report(purchases, purchases_cop, purchases_usd),
            **report_groups(purchases, "bySupplier", lambda record: (record.get("supplier") or "").strip()
                            or "Sin proveedor registrado"),
        },
        "clients": {
            "active": len(active_profiles),
            "frequent": classifications["frequent"],
            "cold": classifications["cold"],
            "regular": classifications["regular"],
            "noHistory": classifications["no_history"],
        },
        "inventory": inventory_report(products, balances),
    }


def analyze(payload):
    state = payload["state"]
    cutoff = date.fromisoformat(payload.get("asOf") or state["asOf"])
    period_start = date.fromisoformat(payload["from"]) if payload.get("from") else cutoff.replace(day=1)
    start_date, end_date = period_start.isoformat(), cutoff.isoformat()
    settings = state["settings"]
    months = month_window(cutoff)
    current_month = months[-1]
    sales_by_month = defaultdict(lambda: ZERO)
    purchases_by_month = defaultdict(lambda: ZERO)
    sales_usd_by_month = defaultdict(UsdTotals)
    purchases_usd_by_month = defaultdict(UsdTotals)
    rates = {row["date"]: decimal_value(row["rate"]) for row in state.get("rates", [])}
    sales_by_client = defaultdict(list)
    cop_by_client = defaultdict(lambda: ZERO)
    sales_by_product = defaultdict(list)
    current_clients = set()
    current_sales = current_purchases = 0
    period_sales_cop = period_purchases_cop = ZERO
    period_sales_usd, period_purchases_usd = UsdTotals(), UsdTotals()
    include_report = payload.get("includeReport") is True
    period_sales, period_purchases = [], []
    sales_to_cost, purchase_cost_history = [], []
    sales_in_period = [row for row in state["sales"] if start_date <= row["date"] <= end_date]

    with localcontext() as context:
        context.prec = 50
        for record, operation_date in confirmed_as_of(state["sales"], cutoff):
            client_id = record["clientId"]
            month = operation_date.isoformat()[:7]
            amount = transaction_cop(record)
            usd = transaction_usd(record, amount, rates)
            sales_by_month[month] += amount
            sales_usd_by_month[month].add(usd)
            if month in months:
                sales_to_cost.append((record["date"], record, amount, usd))
            cop_by_client[client_id] += amount
            sales_by_client[client_id].append((record, operation_date))
            sales_by_product[(client_id, record["productId"])].append((record, operation_date))
            if operation_date >= period_start:
                current_sales += 1
                period_sales_cop += amount
                period_sales_usd.add(usd)
                current_clients.add(client_id)
                if include_report:
                    period_sales.append((record, amount, usd))

        for record, operation_date in confirmed_as_of(state["purchases"], cutoff):
            month = operation_date.isoformat()[:7]
            amount = transaction_cop(record)
            usd = transaction_usd(record, amount, rates)
            purchases_by_month[month] += amount
            purchases_usd_by_month[month].add(usd)
            purchase_cost_history.append((record["date"], record["productId"], amount, decimal_value(record["quantity"])))
            if operation_date >= period_start:
                current_purchases += 1
                period_purchases_cop += amount
                period_purchases_usd.add(usd)
                if include_report:
                    period_purchases.append((record, amount, usd))

        profiles = {
            client["id"]: buyer_profile(client["id"], sales_by_client[client["id"]], cop_by_client[client["id"]], cutoff, settings)
            for client in state["clients"]
        }
        active_profiles = {client["id"]: profiles[client["id"]] for client in state["clients"] if client.get("active", True)}
        products = {
            product["id"]: product["name"]
            for product in state["products"]
            if product.get("active", True) and not product.get("deletedAt")
        }
        balances = state["inventory"] if "inventory" in state else inventory_balances(state, cutoff)
        available = {row["productId"]: decimal_value(row["quantity"]) for row in balances if row["quantity"] is not None}
        suggestions, follow_up = recommendations(active_profiles, sales_by_product, available, cutoff, products)
        estimates = estimate_gross_by_month(months, sales_to_cost, purchase_cost_history, rates)
        trend = [
            {
                "month": month, "salesCop": pesos(sales_by_month[month]), "purchasesCop": pesos(purchases_by_month[month]),
                "salesUsd": sales_usd_by_month[month].amount(), "purchasesUsd": purchases_usd_by_month[month].amount(),
                "salesMissingTrm": sales_usd_by_month[month].missing, "purchasesMissingTrm": purchases_usd_by_month[month].missing,
                **estimates[month].amounts(),
            }
            for month in months
        ]
        clients_by_id = {row["id"]: row.get("name") for row in state["clients"]}
        products_by_id = {row["id"]: row.get("name") for row in state["products"]}
        recent_sales = []
        for row in sorted(sales_in_period, key=lambda row: (row["date"], row["id"]), reverse=True)[:REPORT_ROW_LIMIT]:
            cop = transaction_cop(row)
            usd = transaction_usd(row, cop, rates)
            recent_sales.append({
                "id": row["id"], "date": row["date"], "status": row["status"],
                "clientId": row["clientId"], "clientName": clients_by_id.get(row["clientId"]),
                "productId": row["productId"], "productName": products_by_id.get(row["productId"]),
                "amountCop": pesos(cop), "amountUsd": pesos(usd) if usd is not None else None,
            })
        result = {
            "summary": {
                "month": current_month,
                "periodStart": start_date,
                "salesCop": pesos(period_sales_cop),
                "purchasesCop": pesos(period_purchases_cop),
                "salesUsd": period_sales_usd.amount(),
                "purchasesUsd": period_purchases_usd.amount(),
                "salesMissingTrm": period_sales_usd.missing,
                "purchasesMissingTrm": period_purchases_usd.missing,
                "salesCount": current_sales,
                "voidedSalesCount": sum(row["status"] == "voided" for row in sales_in_period),
                "purchasesCount": current_purchases,
                "voidedPurchasesCount": sum(
                    row["status"] == "voided" and start_date <= row["date"] <= end_date for row in state["purchases"]
                ),
                "activeClients": len(current_clients),
                "coldClients": sum(entry["classification"] == "cold" for entry in profiles.values()),
                "frequentClients": sum(entry["classification"] == "frequent" for entry in profiles.values()),
                "stockAlerts": sum(entry["stockStatus"] == "insufficient" for entry in suggestions),
                "shortageProducts": sum(available.get(product_id, ZERO) < ZERO for product_id in products),
                "availableProducts": sum(available.get(product_id, ZERO) > ZERO for product_id in products),
                "asOf": end_date,
            },
            "trend": trend,
            "recentSales": recent_sales,
            "clients": list(profiles.values()),
            "suggestions": suggestions,
            "followUp": follow_up,
        }
        if include_report:
            result["reportDetails"] = report_details(state, active_profiles, products, balances, period_sales, period_purchases,
                                                       period_sales_cop, period_purchases_cop,
                                                       period_sales_usd, period_purchases_usd)
        if payload.get("includeInventory"):
            result["inventory"] = balances
        return result


def main():
    try:
        result = analyze(json.load(sys.stdin.buffer))
    except (ArithmeticError, KeyError, TypeError, ValueError) as error:
        print(f"No se pudo calcular la analítica: {error}", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

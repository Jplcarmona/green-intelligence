from datetime import date, timedelta
from decimal import Decimal
import unittest

from analytics import analyze, transaction_cop


CUTOFF = "2026-10-31"


def transaction(identifier, when, client, **fields):
    return {
        "id": identifier,
        "date": when,
        "clientId": client,
        "productId": "p1",
        "quantity": "1",
        "unitPrice": "100000",
        "currency": "COP",
        "discount": "0",
        "status": "confirmed",
        "rate": None,
        **fields,
    }


def sample_state(*clients, sales=(), purchases=(), stock=()):
    return {
        "asOf": CUTOFF,
        "source": "synthetic",
        "settings": {"frequentMin": 3, "coldDays": 90},
        "clients": [{"id": identifier} for identifier in clients],
        "products": [{"id": "p1", "name": "Cajas de prueba"}],
        "sales": list(sales),
        "purchases": list(purchases),
        "stock": list(stock),
        "rates": [],
    }


def overview(state, as_of=CUTOFF):
    return analyze({"state": state, "asOf": as_of})


class MonetaryTests(unittest.TestCase):
    def test_view_in_usd_uses_the_operation_rate_and_marks_incomplete_coverage(self):
        sales = [
            transaction("cop", "2026-10-10", "a", unitPrice="500000"),
            transaction("more-usd", "2026-10-20", "b", unitPrice="400000"),
            transaction("original-usd", "2026-10-10", "a", unitPrice="25", quantity="2",
                        discount="20", currency="USD", rate="4000"),
            transaction("no-rate", "2026-10-21", "c", unitPrice="1000"),
        ]
        purchases = [transaction("no-purchase-rate", "2026-10-21", None, unitPrice="45000")]
        state = sample_state("a", "b", "c", sales=sales, purchases=purchases)
        state["rates"] = [{"date": "2026-10-10", "rate": "5000"}, {"date": "2026-10-20", "rate": "2000"}]
        view = analyze({"state": state, "includeReport": True})
        summary = view["summary"]
        self.assertEqual((summary["salesCop"], summary["salesUsd"], summary["salesMissingTrm"]), ("1061000.00", "340.00", 1))
        self.assertEqual((summary["purchasesUsd"], summary["purchasesMissingTrm"]), (None, 1))
        self.assertEqual((view["trend"][-2]["salesUsd"], view["trend"][-1]["salesUsd"]), ("0.00", "340.00"))
        details = view["reportDetails"]["sales"]
        self.assertEqual(details["averageUsd"], "113.33")
        self.assertEqual([row["id"] for row in details["byClient"]], ["a", "b", "c"])
        self.assertEqual([(row["id"], row["amountUsd"]) for row in details["byClientUsd"]],
                         [("b", "200.00"), ("a", "140.00"), ("c", None)])
        self.assertEqual({row["id"]: row["amountUsd"] for row in view["recentSales"]},
                         {"cop": "100.00", "more-usd": "200.00", "original-usd": "40.00", "no-rate": None})

    def test_case_cop_discount_and_usd_historical_rate(self):
        cop = transaction("cop", CUTOFF, "cliente", quantity="2", discount="10")
        usd = transaction("usd", CUTOFF, "cliente", quantity="3", unitPrice="100", currency="USD", rate="4000")
        self.assertEqual(transaction_cop(cop), Decimal("180000"))
        self.assertEqual(transaction_cop(usd), Decimal("1200000"))
        state = sample_state("cliente", sales=[cop, usd])
        state["rates"] = [{"date": CUTOFF, "rate": "3900", "source": "synthetic"}]
        self.assertEqual(overview(state)["summary"]["salesCop"], "1380000.00")

    def test_missing_applied_rate_stops_instead_of_understating_total(self):
        unknown_usd = transaction("usd", CUTOFF, "cliente", currency="USD")
        with self.assertRaisesRegex(ValueError, "tasa histórica aplicada"):
            overview(sample_state("cliente", sales=[unknown_usd]))

    def test_cent_rounding_after_aggregation(self):
        sales = [transaction(f"v{index}", CUTOFF, "cliente", unitPrice="0.005") for index in range(2)]
        result = overview(sample_state("cliente", sales=sales))
        self.assertEqual(result["summary"]["salesCop"], "0.01")
        self.assertEqual(result["clients"][0]["totalCop"], "0.01")

    def test_estimated_cost_and_profit_use_only_matching_purchases_at_sale_date(self):
        sales = [
            transaction("no-cost", "2026-10-12", "a", productId="p2"),
            transaction("loss", "2026-10-11", "a", unitPrice="5000"),
            transaction("usd", "2026-10-01", "a", quantity="2", unitPrice="6.25", currency="USD", rate="4000"),
            transaction("before-cost", "2026-09-30", "a"),
            transaction("voided", "2026-10-13", "a", status="voided"),
        ]
        purchases = [
            transaction("unrelated", "2026-09-29", None, productId="p3"),
            transaction("later", "2026-10-19", None),
            transaction("same-day", "2026-10-01", None, quantity="2", unitPrice="20000", discount="25"),
            transaction("voided-buy", "2026-10-10", None, status="voided"),
            transaction("second", "2026-10-10", None, unitPrice="15", currency="USD", rate="4000"),
            transaction("late-p2", "2026-10-15", None, productId="p2"),
        ]
        state = sample_state("a", sales=sales, purchases=purchases)
        state["rates"] = [{"date": "2026-10-01", "rate": "5000"}]
        august, september, october = overview(state)["trend"][-3:]
        self.assertEqual(august["grossProfitCop"], "0.00")
        self.assertIsNone(september["costOfSalesCop"])
        self.assertIsNone(september["grossProfitCop"])
        self.assertEqual(september["salesWithoutCost"], 1)
        self.assertEqual(october["costOfSalesCop"], "60000.00")
        self.assertEqual(october["grossProfitCop"], "-5000.00")
        self.assertEqual(october["costOfSalesUsd"], "7.50")
        self.assertEqual(october["grossProfitUsd"], "5.00")
        self.assertEqual((october["salesWithoutCost"], october["estimateMissingTrm"]), (1, 1))
        self.assertEqual(overview(state, "2026-10-10")["trend"][-1]["grossProfitCop"], "20000.00")


class IndicatorTests(unittest.TestCase):
    def test_month_cutoff_prior_period_voids_and_future_rows(self):
        sales = [
            transaction("sept", "2026-09-30", "a"),
            transaction("first", "2026-10-01", "b"),
            transaction("today", "2026-10-14", "b", unitPrice="200000"),
            transaction("voided", "2026-10-10", "c", status="voided"),
            transaction("future", "2026-10-15", "c"),
            transaction("winter", "2025-12-31", "a", unitPrice="25000"),
        ]
        purchases = [
            transaction("p", "2026-10-12", None, unitPrice="45000"),
            transaction("future-p", "2026-10-15", None),
            transaction("voided-p", "2026-10-10", None, status="voided"),
            transaction("past-voided-p", "2026-09-29", None, status="voided"),
        ]
        result = overview(sample_state("a", "b", "c", sales=sales, purchases=purchases), "2026-10-14")
        summary = result["summary"]
        self.assertEqual((summary["salesCount"], summary["salesCop"]), (2, "300000.00"))
        self.assertEqual((summary["purchasesCount"], summary["purchasesCop"]), (1, "45000.00"))
        self.assertEqual((summary["activeClients"], summary["month"], summary["asOf"]), (1, "2026-10", "2026-10-14"))
        self.assertEqual([row["month"] for row in result["trend"]], ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"])
        self.assertEqual(result["trend"][-2]["salesCop"], "100000.00")
        self.assertEqual(result["clients"][0]["salesThisYear"], 1)
        self.assertEqual(result["clients"][0]["totalCop"], "125000.00")
        self.assertEqual(result["clients"][2]["classification"], "no_history")
        state = sample_state("a", "b", "c", sales=sales, purchases=purchases, stock=[
            {"id": "s1", "date": "2026-10-10", "productId": "p2", "quantity": "4"},
        ])
        state["products"].append({"id": "p2", "name": "Producto disponible"})
        ranged = analyze({"state": state, "from": "2026-09-30", "asOf": "2026-10-10", "includeReport": True})
        self.assertEqual(
            tuple(ranged["summary"][field] for field in ("periodStart", "salesCount", "salesCop", "voidedSalesCount", "shortageProducts")),
            ("2026-09-30", 2, "200000.00", 1, 1))
        self.assertEqual(ranged["trend"][-1]["salesCop"], "100000.00")
        self.assertEqual(ranged["summary"]["voidedPurchasesCount"], 1)
        self.assertEqual(ranged["summary"]["availableProducts"], 1)
        self.assertEqual(ranged["summary"]["purchasesCop"], "0.00")
        self.assertEqual({row["id"] for row in ranged["recentSales"]}, {"sept", "first", "voided"})
        self.assertEqual(ranged["reportDetails"]["sales"]["byCurrency"][0]["amountCop"], "200000.00")
        self.assertEqual(ranged["reportDetails"]["sales"]["averageCop"], "100000.00")

    def test_limits_89_90_91_and_configurable_thresholds(self):
        sales = []
        for position, days in enumerate((89, 90, 91)):
            client_id = f"cliente-{days}"
            last = date.fromisoformat(CUTOFF) - timedelta(days=days)
            for previous in (30, 15, 0):
                purchase_date = (last - timedelta(days=previous)).isoformat()
                sales.append(transaction(f"v{position}-{previous}", purchase_date, client_id))
        state = sample_state("cliente-89", "cliente-90", "cliente-91", "sin-historia", sales=sales)
        result = overview(state)
        self.assertEqual([row["daysSince"] for row in result["clients"]], [89, 90, 91, None])
        self.assertEqual([row["classification"] for row in result["clients"]], ["frequent", "frequent", "cold", "no_history"])
        state["settings"] = {"frequentMin": 4, "coldDays": 91}
        self.assertEqual([row["classification"] for row in overview(state)["clients"]], ["regular", "regular", "regular", "no_history"])


class ReportDetailsTests(unittest.TestCase):
    def test_monthly_groups_ticket_and_applied_rates(self):
        sales = [
            transaction("cop", "2026-10-01", "c1", quantity="2", discount="10"),
            transaction("usd", "2026-10-15", "c2", productId="p2", quantity="3", unitPrice="100", currency="USD", rate="4000"),
            transaction("fraction1", "2026-10-14", "c1", amountCopExact="0.005"),
            transaction("fraction2", "2026-10-14", "c1", amountCopExact="0.005"),
            transaction("outside", "2026-10-16", "c2", currency="USD", rate="9999"),
            transaction("voided", "2026-10-12", "c2", status="voided", currency="USD", rate="9999"),
            transaction("history", "2026-09-30", "c2", currency="USD", rate="9999"),
        ]
        purchases = [
            transaction("p1", "2026-10-01", None, supplier="Proveedor Norte", unitPrice="10", currency="USD", rate="3800"),
            transaction("p2", "2026-10-12", None, supplier="Proveedor Norte", unitPrice="10", currency="USD", rate="4000"),
            transaction("p3", "2026-10-15", None, unitPrice="1000"),
        ]
        state = sample_state("c1", "c2", "c3", "c4", sales=sales, purchases=purchases)
        state["clients"][0].update(name="Cliente Centro", city=" Bogotá ")
        state["clients"][1].update(active=False)
        cutoff = "2026-10-15"
        baseline = overview(state, cutoff)
        self.assertNotIn("reportDetails", baseline)
        response = analyze({"state": state, "asOf": cutoff, "includeReport": True})
        details = response.pop("reportDetails")
        self.assertEqual(response, baseline)
        sales_cop = {
            "averageCop": "345000.00",
            "byClient": [
                {"id": "c2", "label": "c2", "count": 1, "amountCop": "1200000.00"},
                {"id": "c1", "label": "Cliente Centro", "count": 3, "amountCop": "180000.01"},
            ],
            "byCity": [
                {"label": "Sin ciudad registrada", "count": 1, "amountCop": "1200000.00"},
                {"label": "Bogotá", "count": 3, "amountCop": "180000.01"},
            ],
            "byProduct": [
                {"id": "p2", "label": "p2", "count": 1, "amountCop": "1200000.00"},
                {"id": "p1", "label": "Cajas de prueba", "count": 3, "amountCop": "180000.01"},
            ],
            "byCurrency": [
                {"label": "USD", "count": 1, "amountCop": "1200000.00"},
                {"label": "COP", "count": 3, "amountCop": "180000.01"},
            ],
            "trm": {"usdCount": 1, "minRate": "4000", "maxRate": "4000"},
        }
        purchases_cop = {
            "averageCop": "26333.33",
            "bySupplier": [
                {"label": "Proveedor Norte", "count": 2, "amountCop": "78000.00"},
                {"label": "Sin proveedor registrado", "count": 1, "amountCop": "1000.00"},
            ],
            "byCurrency": [
                {"label": "USD", "count": 2, "amountCop": "78000.00"},
                {"label": "COP", "count": 1, "amountCop": "1000.00"},
            ],
            "trm": {"usdCount": 2, "minRate": "3800", "maxRate": "4000"},
        }
        self.assertEqual({key: details["sales"][key] for key in sales_cop}, sales_cop)
        self.assertEqual({key: details["purchases"][key] for key in purchases_cop}, purchases_cop)
        self.assertEqual(details["clients"], {"active": 3, "frequent": 1, "cold": 0, "regular": 0, "noHistory": 2})

    def test_rankings_use_label_and_id_to_break_ties_and_limit_the_rows(self):
        client_ids = [f"c{index:02}" for index in range(12)]
        sales = [transaction(client_id, CUTOFF, client_id) for client_id in reversed(client_ids)]
        state = sample_state(*reversed(client_ids), sales=sales)
        for client in state["clients"]:
            client["name"] = "Mismo nombre"
        report = analyze({"state": state, "includeReport": True})["reportDetails"]
        self.assertEqual([row["id"] for row in report["sales"]["byClient"]], client_ids[:10])
        self.assertEqual(report["sales"]["trm"], {"usdCount": 0, "minRate": None, "maxRate": None})
        self.assertIsNone(report["purchases"]["averageCop"])

    def test_inventory_at_cutoff_distinguishes_zero_from_no_observation(self):
        stock = [
            {"id": "past", "productId": "p1", "date": "2026-10-22", "quantity": "7"},
            {"id": "latest", "productId": "p1", "date": "2026-10-24", "quantity": "0"},
            {"id": "deleted", "productId": "p1", "date": "2026-10-25", "quantity": "9", "deletedAt": "2026-10-27"},
            {"id": "bulk", "productId": "p2", "date": "2026-10-23", "quantity": "2.125"},
            {"id": "future", "productId": "p3", "date": "2026-11-01", "quantity": "15"},
            {"id": "inactive", "productId": "p4", "date": "2026-10-25", "quantity": "11"},
        ]
        state = sample_state(stock=stock)
        state["products"] = [
            {"id": "p1", "name": "Cajas", "unit": "caja"},
            {"id": "p2", "name": "Material", "unit": "kg"},
            {"id": "p3", "name": "Etiqueta", "unit": "caja"},
            {"id": "p4", "name": "Archivado", "unit": "unidad", "active": False},
            {"id": "p5", "name": "Eliminado", "unit": "unidad", "deletedAt": "2026-10-25"},
        ]
        report = analyze({"state": state, "includeReport": True})["reportDetails"]
        self.assertEqual(report["inventory"], {
            "activeProducts": 3,
            "observedProducts": 2,
            "zeroProducts": 1,
            "negativeProducts": 0,
            "missingProducts": 1,
            "recent": [
                {"id": "p1", "label": "Cajas", "unit": "caja", "quantity": "0", "date": "2026-10-24"},
                {"id": "p2", "label": "Material", "unit": "kg", "quantity": "2.125", "date": "2026-10-23"},
            ],
            "missing": [{"id": "p3", "label": "Etiqueta"}],
        })


class RecommendationTests(unittest.TestCase):
    def test_norte_median_and_snapshots(self):
        sales = [transaction(f"v{index}", day, "norte", quantity=qty) for index, (day, qty) in enumerate([
            ("2026-07-14", "9"), ("2026-08-28", "10"), ("2026-10-12", "11"),
        ])]
        state = sample_state("norte", sales=sales)
        initial = overview(state)["suggestions"][0]
        self.assertEqual((initial["stock"], initial["stockStatus"]), ("-30", "insufficient"))
        state["stock"] = [
            {"id": "s1", "date": "2026-10-11", "productId": "p1", "quantity": "15"},
            {"id": "s2", "date": "2026-10-14", "productId": "p1", "quantity": "4"},
            {"id": "s3", "date": "2026-11-01", "productId": "p1", "quantity": "10"},
        ]
        result = overview(state)
        suggestion = result["suggestions"][0]
        self.assertEqual(suggestion["id"], initial["id"])
        self.assertEqual((suggestion["quantity"], suggestion["expectedDate"], suggestion["intervalDays"]), ("10", "2026-11-26", 45))
        self.assertEqual((suggestion["stock"], suggestion["stockStatus"], result["summary"]["stockAlerts"]), ("4", "insufficient", 1))
        later = overview(state, "2026-11-01")
        self.assertEqual(later["suggestions"][0]["stockStatus"], "sufficient")

    def test_two_sales_same_day_cold_and_missed_follow_up(self):
        histories = {
            "taller": ("2026-09-28", "2026-10-12"),
            "mismo-dia": ("2026-10-12", "2026-10-12", "2026-10-12"),
            "sur": ("2026-06-20",),
            "vencido": ("2026-08-01", "2026-08-11", "2026-08-21"),
        }
        sales = [transaction(f"{client}-{index}", day, client) for client, days in histories.items() for index, day in enumerate(days)]
        result = overview(sample_state(*histories, sales=sales))
        self.assertEqual(result["suggestions"], [])
        self.assertEqual([entry["clientId"] for entry in result["followUp"]], ["sur", "vencido"])
        self.assertIn("vencida el 2026-08-31", result["followUp"][1]["reason"])


if __name__ == "__main__":
    unittest.main()

/** Pruebas de management. Cada test/it nombra el comportamiento esperado; los datos y dependencias de ensayo permiten comprobarlo de forma repetible. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const compile = (s) =>
  "data:text/javascript;base64," +
  Buffer.from(
    ts.transpileModule(s, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
  ).toString("base64");
const base = compile(
  readFileSync(
    new URL("../app/components/ficha/model.ts", import.meta.url),
    "utf8",
  ),
);
const m = await import(
  compile(
    readFileSync(
      new URL("../app/components/management/model.ts", import.meta.url),
      "utf8",
    ).replaceAll('"../ficha/model"', JSON.stringify(base)),
  )
);
const { newMonth } = await import(base);

test("la comparación incluye honorarios sin factura y separa los montos registrados", () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({
    id: String(i), amount: 15000, number: "", date: "",
  }))
  const summary = m.invoiceSummary(rows)
  assert.deepEqual(summary, { total: 45000, registered: 0, pending: 45000, pendingCount: 3 })
  assert.equal(summary.total - 40000, 5000)
})

test("las facturas registradas requieren número y fecha y conservan otros servicios", () => {
  const rows = [
    { amount: 15000, number: "123", date: "2026-11-30", kind: "monthly" },
    { amount: 8000, number: "124", date: "2026-11-30", kind: "extra" },
    { amount: 9000, number: "   ", date: "2026-11-30" },
    { amount: 10000, number: "125", date: "" },
  ]
  assert.deepEqual(m.invoiceSummary(rows), {
    total: 42000, registered: 23000, pending: 19000, pendingCount: 2,
  })
  assert.deepEqual(m.invoiceSummary([]), { total: 0, registered: 0, pending: 0, pendingCount: 0 })
})

function fixture() {
  const a = newMonth("a", "2026-07"),
    b = newMonth("a", "2026-08");
  a.amounts.Honorarios = 100;
  a.amounts.Impuestos = 200;
  b.amounts.Honorarios = 100;
  return {
    version: 1,
    revision: "r",
    clients: [
      {
        id: "a",
        name: "Cliente de prueba",
        phone: "",
        note: "",
        documentUrl: "",
      },
    ],
    months: [a, b],
    payments: [],
  };
}
const payment = {
  clientId: "a",
  through: "2026-08",
  concept: "Todos",
  amount: 150,
  date: "2026-08-20",
  note: "Prueba",
  method: "Transferencia",
  destination: "tributek",
};
test("FIFO distribuye un pago por período y mantiene un movimiento agrupado", () => {
  const d = m.allocatePayment(fixture(), payment);
  assert.deepEqual(
    d.payments.map((p) => [p.period, p.concept, p.amount]),
    [
      ["2026-07", "Honorarios", 100],
      ["2026-07", "Impuestos", 50],
    ],
  );
  assert.equal(new Set(d.payments.map((p) => p.transferId)).size, 1);
  assert.equal(m.debt(d, "a", "2026-08"), 100);
});
test("pago por concepto no toca impuestos ni otros conceptos", () => {
  const d = m.allocatePayment(fixture(), { ...payment, concept: "Honorarios" });
  assert.deepEqual(
    d.payments.map((p) => p.amount),
    [100, 50],
  );
  assert.equal(m.balance(d, d.months[0], "Impuestos"), 200);
});
test("rechaza sobrepago sin escribir una distribución parcial", () => {
  const d = fixture();
  assert.throws(() => m.allocatePayment(d, { ...payment, amount: 401 }));
  assert.equal(d.payments.length, 0);
});
function postponed() {
  return m.postpone(fixture(), {
    id: "defer",
    clientId: "a",
    period: "2026-07",
    concept: "Impuestos",
    amount: 200,
    due: "2026-09-20",
    note: "",
  });
}

test("guardar diciembre conserva la postergación y los abonos de noviembre", () => {
  const previous = newMonth("a", "2026-11")
  previous.amounts.Impuestos = 40000
  const current = newMonth("a", "2026-12")
  current.amounts.Impuestos = 40000
  const data = m.postpone({ ...fixture(), months: [previous, current] }, {
    id: "noviembre", clientId: "a", period: "2026-11", concept: "Impuestos",
    amount: 40000, due: "2026-12-20", note: "Postergación anterior",
  })
  data.payments = [{
    id: "abono", clientId: "a", period: "2026-11", concept: "Impuestos",
    amount: 10000, date: "2026-11-30", createdAt: "2026-11-30T12:00:00Z", note: "", deferredId: "noviembre",
  }]
  // Reproduce la carga incompleta que provocaba el aviso al cambiar de mes.
  assert.throws(() => m.updateMonth({ ...data, months: [current], payments: [] }, { ...current, sent: true }), /postergación/)
  const saved = m.updateMonth(data, { ...current, sent: true })
  assert.equal(saved.months.find(row => row.period === "2026-12").sent, true)
  assert.equal(saved.months.find(row => row.period === "2026-12").amounts.Impuestos, 40000)
  assert.equal(m.deferralBalance(saved, m.extra(saved).deferrals[0]), 30000)
  assert.deepEqual(saved.management.deferrals, data.management.deferrals)
  assert.deepEqual(saved.payments, data.payments)
})

test("postergación conserva origen, sale del exigible y del mensaje", () => {
  const d = postponed();
  assert.equal(d.months[0].amounts.Impuestos, 200);
  assert.equal(m.totals(d, d.months[0]).total, 100);
  assert.equal(m.reportRows(d, "a", "2026-07", false).length, 1);
  assert.equal(m.deferralBalance(d, m.extra(d).deferrals[0]), 200);
});
test("pago todo excluye postergación y no duplica deuda", () => {
  const d = m.allocatePayment(postponed(), { ...payment, amount: 200 });
  assert.equal(m.debt(d, "a", "2026-08"), 0);
  assert.equal(m.deferralBalance(d, m.extra(d).deferrals[0]), 200);
});
test("abonar postergación no reabre el saldo del período", () => {
  const d = m.allocatePayment(postponed(), {
    ...payment,
    amount: 50,
    deferredId: "defer",
  });
  assert.equal(m.balance(d, d.months[0], "Impuestos"), 0);
  assert.equal(m.deferralBalance(d, m.extra(d).deferrals[0]), 150);
  assert.throws(() => m.removeDeferral(d, "defer"));
});
test("eliminar postergación sin abonos restaura saldo original", () => {
  const d = m.removeDeferral(postponed(), "defer");
  assert.equal(m.balance(d, d.months[0], "Impuestos"), 200);
});
test("reducir obligación bajo una postergación se rechaza", () => {
  const d = postponed();
  const month = {
    ...d.months[0],
    amounts: { ...d.months[0].amounts, Impuestos: 100 },
  };
  assert.throws(() => m.updateMonth(d, month));
});
test("corregir un movimiento reemplaza todos sus repartos atómicamente", () => {
  const original = m.allocatePayment(fixture(), payment);
  const key = original.payments[0].transferId;
  const base = {
    ...original,
    payments: original.payments.filter((p) => p.transferId !== key),
  };
  const updated = m.allocatePayment(base, {
    ...payment,
    amount: 40,
    concept: "Honorarios",
  });
  assert.equal(updated.payments.length, 1);
  assert.equal(m.debt(updated, "a", "2026-08"), 160);
  assert.equal(original.payments.length, 2);
});
test("datos antiguos sin gestión adicional conservan saldos e historial", () => {
  const d = fixture();
  assert.equal(m.validateLedger(d), d);
  assert.equal(m.debt(d, "a", "2026-08"), 200);
  assert.equal(m.extra(d).invoices.length, 0);
});

test("guarda y restaura pagos sin glosa conservando el método", () => {
  for (const method of ["Transferencia", "Efectivo", "Otro"]) {
    const d = m.allocatePayment(fixture(), { ...payment, note: "", method });
    const restored = m.validateLedger(d);
    assert.ok(restored.payments.every(p => p.note === "" && p.method === method));
  }
});

test("impide ingresar Postergación como concepto nuevo", () => {
  const d = fixture();
  const month = { ...d.months[0], amounts: { ...d.months[0].amounts, Postergación: 500 } };
  assert.throws(() => m.updateMonth(d, month), /Usa Postergar/);
});

test("conserva postergación antigua y abonos al editar otros conceptos", () => {
  let d = fixture();
  d.months[0].amounts.Postergación = 2000;
  d = m.allocatePayment(d, { ...payment, concept: "Postergación", amount: 1500 });
  const edited = { ...d.months[0], amounts: { ...d.months[0].amounts, Convenio: 50000 } };
  d = m.updateMonth(d, edited);
  assert.equal(m.balance(d, d.months[0], "Postergación"), 500);
  d = m.postpone(d, { id: "legacy", clientId: "a", period: "2026-07", concept: "Postergación", amount: 500, due: "2026-10-20", note: "" });
  assert.equal(m.balance(d, d.months[0], "Postergación"), 0);
  assert.equal(m.deferralBalance(d, m.extra(d).deferrals[0]), 500);
  assert.equal(d.payments[0].amount, 1500);
  assert.equal(d.months[0].amounts.Postergación, 2000);
});

test("corregir conserva la referencia compartida y las cuentas tras restaurar", () => {
  const original = m.allocatePayment(fixture(), {...payment, originAccount:"Banco A 123", receivingAccount:"Banco B 456"});
  const key = original.payments[0].transferId;
  const base = {...original,payments:[]};
  const next = m.allocatePayment(base,{...payment,amount:140,originAccount:"Banco A 123",receivingAccount:"Banco B 456"},key);
  const restored = m.validateLedger(JSON.parse(JSON.stringify(next)));
  assert.ok(restored.payments.every(p=>p.transferId===key && p.originAccount==="Banco A 123" && p.receivingAccount==="Banco B 456"));
  assert.equal(restored.payments.reduce((sum,p)=>sum+p.amount,0),140);
  assert.throws(()=>m.allocatePayment(fixture(),{...payment,originAccount:"x".repeat(201)}));
});
test("nombres visibles más precisos conservan las claves históricas",async()=>{
  const {conceptLabel,concepts}=await import(base);
  assert.equal(conceptLabel("Cotizaciones"),"Cotizaciones previsionales");
  assert.ok(concepts.includes("Cotizaciones"));
});

test("reembolsos pendientes se cobran sin incluirlos en ingresos de servicios", async () => {
  const d = fixture();
  d.months[0].amounts.Cobranza = 80;
  d.months[0].amounts.Convenio = 60;
  const {services, receivables, conceptLabel, serviceDebt} = await import(base);
  assert.equal(services.includes("Cobranza"), false);
  assert.equal(receivables.includes("Cobranza"), true);
  assert.equal(m.debt(d,"a","2026-08"),280);
  assert.equal(serviceDebt(d,"a","2026-08"),200);
  assert.ok(m.reportRows(d,"a","2026-08",true).some(r=>r.concept==="Cobranza" && r.amount===80));
  assert.ok(!m.reportRows(d,"a","2026-08",true).some(r=>r.concept==="Convenio"));
  const next=m.allocatePayment(d,{...payment,concept:"Cobranza",amount:30});
  assert.equal(m.debt(next,"a","2026-08"),250);
  assert.deepEqual(m.receivedByCategory(next,"2026-08"),{services:0,reimbursements:30});
  assert.equal(m.balance(next,next.months[0],"Impuestos"),200);
  assert.equal(m.balance(next,next.months[0],"Convenio"),60);
  const restored=m.validateLedger(JSON.parse(JSON.stringify(next)));
  assert.equal(m.balance(restored,restored.months[0],"Cobranza"),50);
  assert.equal(conceptLabel("Convenio"),"Cuotas de convenio de deuda con TGR");
  assert.equal(conceptLabel("Cobranza"),"Reembolso de gastos por cuenta del cliente");
});
test("ingresos separa honorarios, reembolsos e importes pagados a instituciones",()=>{
  const d=fixture();d.months[0].amounts.Cobranza=80;
  let next=m.allocatePayment(d,{...payment,concept:"Honorarios",amount:50});
  next=m.allocatePayment(next,{...payment,concept:"Cobranza",amount:20});
  next=m.allocatePayment(next,{...payment,concept:"Impuestos",amount:40,destination:"institution"});
  assert.deepEqual(m.receivedByCategory(next,"2026-08"),{services:50,reimbursements:20});
  assert.deepEqual(m.receivedByCategory(next,"2026-07"),{services:0,reimbursements:0});
});

test('auditoría permite iguales IDs en factura y postergación de tablas diferentes', () => {
  const d = fixture()
  d.management = m.blankManagement()
  d.management.deferrals = [{ id:'1', clientId:'a', period:'2026-07', concept:'Impuestos', amount:50, due:'2026-09-20', note:'' }]
  d.management.invoices = [{ id:'1', clientId:'a', period:'2026-08', kind:'monthly', name:'QA', rut:'19000001-K', amount:100, description:'Ficticio',number:'',date:'',note:'' }]
  assert.equal(m.validateLedger(d), d)
  assert.throws(() => m.validateLedger({...d,management:{...d.management,invoices:[...d.management.invoices,...d.management.invoices]}}), /facturación/)
  assert.throws(() => m.validateLedger({...d,management:{...d.management,deferrals:[...d.management.deferrals,...d.management.deferrals]}}), /postergación/)
})

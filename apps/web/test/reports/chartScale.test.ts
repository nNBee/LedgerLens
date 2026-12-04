import assert from "node:assert/strict";
import test from "node:test";
import { monthlyChartModel } from "../../src/features/reports/chartScale.ts";
import { formatMoney } from "../../src/shared/format.ts";
const report = (incomingHuf: string, outgoingHuf: string) => ({ months: [{ month: "2026-01", incomingHuf, outgoingHuf }] });

test("zero, tiny, signed and flat ranges have unique uniformly spaced exact integer ticks", () => {
  for (const values of [["0","0"],["1","0"],["-1","0"],["-1","1"],["7","7"],["-400","-400"],
    ["-900719925474099312345","900719925474099312345"]]) {
    const model=monthlyChartModel(report(values[0],values[1]));
    assert.ok(model.ticks.length>=2&&model.ticks.length<=7);
    assert.equal(new Set(model.ticks.map(t=>t.amount)).size,model.ticks.length);
    assert.equal(new Set(model.ticks.map(t=>t.coordinate)).size,model.ticks.length);
    for(let i=1;i<model.ticks.length;i++){
      assert.equal(BigInt(model.ticks[i].amount)-BigInt(model.ticks[i-1].amount),BigInt(model.step));
      assert.ok(model.ticks[i].coordinate>model.ticks[i-1].coordinate);
    }
    for(const row of model.data)for(const value of [row.incomingCoordinate,row.outgoingCoordinate])assert.ok(Number.isFinite(value)&&value>=0&&value<=1);
    assert.ok(model.zero>=0&&model.zero<=1);
    assert.ok(model.ticks.some(t=>t.amount==="0"));
    for(const tick of model.ticks)assert.equal(model.tickLabel(tick.coordinate),formatMoney(tick.amount));
  }
  assert.deepEqual(monthlyChartModel(report("0","1")).ticks.map(t=>t.amount),["0","1"]);
  assert.deepEqual(monthlyChartModel(report("-1","1")).ticks.map(t=>t.amount),["-1","0","1"]);
});

test("round 1/2/5 steps cover the full range and include explicit zero",()=>{
  const model=monthlyChartModel(report("9600000","4300000"));
  assert.equal(model.step,"5000000");assert.deepEqual(model.ticks.map(t=>model.tickLabel(t.coordinate)),["0","5,000,000","10,000,000"]);
  const mixed=monthlyChartModel(report("-7","9"));assert.deepEqual(mixed.ticks.map(t=>t.amount),["-10","-5","0","5","10"]);
});

test("only bounded coordinates become Number; original amounts beyond Number's finite range remain exact",()=>{
  const huge="9".repeat(400),input=report(huge,"-"+huge),saved=JSON.stringify(input),model=monthlyChartModel(input);
  assert.equal(JSON.stringify(input),saved);assert.equal(model.data[0].incomingHuf,huge);assert.equal(model.data[0].outgoingHuf,"-"+huge);
  assert.ok(Number.isFinite(model.data[0].incomingCoordinate));assert.ok(Number.isFinite(model.data[0].outgoingCoordinate));
  assert.ok(model.axisWidth>300);assert.ok(model.minimumWidth>model.axisWidth);
});

test("tick positions use the same exact bounds as plotted coordinates",()=>{
  const model=monthlyChartModel(report("-12345","99999"));
  const min=BigInt(model.lower),span=BigInt(model.upper)-min;
  for(const tick of model.ticks)assert.equal(tick.coordinate,Number(((BigInt(tick.amount)-min)*1_000_000_000n)/span)/1_000_000_000);
  assert.equal(model.tickLabel(0.123456789),"");
  assert.deepEqual(monthlyChartModel({months:[]}).data,[]);
});

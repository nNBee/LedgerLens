import { expect, test, type Page } from "@playwright/test";
import type { MonthlyReport } from "@ledgerlens/contracts";

const standard:MonthlyReport={months:[
  {month:"2026-01",incomingHuf:"1000000",outgoingHuf:"2000000"},
  {month:"2026-02",incomingHuf:"5000000",outgoingHuf:"6000000"},
  {month:"2026-03",incomingHuf:"9000000",outgoingHuf:"9500000"},
]};
const huge:MonthlyReport={months:[
  {month:"2026-01",incomingHuf:"-900719925474099312345",outgoingHuf:"900719925474099312346"},
  {month:"2026-02",incomingHuf:"900719925474099312347",outgoingHuf:"-900719925474099312348"},
]};
async function setup(page:Page,report:MonthlyReport){
  const external:string[]=[];
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(!["127.0.0.1","localhost"].includes(url.hostname)){external.push(url.origin);return route.abort();}
    return route.continue();
  });
  await page.route("**/api/reports/monthly",route=>route.fulfill({json:report}));
  await page.route("**/api/reports/partners",route=>route.fulfill({json:{partners:[
    {partnerId:"synthetic-a",displayName:"Fictional partner with a long name",incomingHuf:"1250000",outgoingHuf:"-15000"},
    {partnerId:"synthetic-b",displayName:"Second Example Partner",incomingHuf:"0",outgoingHuf:"7500000"},
  ]}}));
  await page.route("**/api/invoices?**",route=>route.fulfill({json:{items:[],page:{limit:20,offset:0,total:0,nextOffset:null}}}));
  await page.goto("/");
  await page.evaluate(()=>document.fonts.ready);
  await expect(page.locator(".monthly-y-tick").first()).toBeVisible();
  return external;
}
async function monthPoint(page:Page,label:string){
  const tick=page.locator(".monthly-x-tick").filter({hasText:label});
  const chart=await page.locator(".recharts-wrapper").boundingBox();
  if(!chart)throw Error("Synthetic chart layout unavailable");
  const box=await tick.count() ? await tick.boundingBox() : null;
  const firstPath=await page.locator(".recharts-line-curve").first().getAttribute("d");
  const firstX=/^M([-\d.]+),/.exec(firstPath??"");
  if(!box&&!firstX)throw Error("Synthetic chart point unavailable");
  const x=box?box.x+box.width/2:chart.x+Number(firstX![1]);
  return {x,y:chart.y+100,relative:{x:x-chart.x,y:100}};
}
async function screenshot(page:Page,name:string){
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:`${process.env.SCREENSHOT_DIR}/${name}.png`,fullPage:true});
}

test("wide chart uses local Jakarta fonts, round full-number axes, straight colored lines and exact shared tooltip",async({page})=>{
  await page.setViewportSize({width:1440,height:1100});
  const external=await setup(page,standard);
  expect(await page.locator(".monthly-y-tick").allTextContents()).toEqual(["0","5,000,000","10,000,000"]);
  await expect(page.getByText("Amount (HUF)",{exact:true})).toBeVisible();
  expect(await page.locator(".recharts-cartesian-grid-vertical line").count()).toBe(0);
  const lines=page.locator(".recharts-line-curve");await expect(lines).toHaveCount(2);
  expect(await lines.nth(0).getAttribute("stroke")).toBe("#008ED6");
  expect(await lines.nth(1).getAttribute("stroke")).toBe("#009B83");
  for(const d of await lines.evaluateAll(nodes=>nodes.map(n=>n.getAttribute("d"))))expect(d).not.toMatch(/[CQ]/);
  const point=await monthPoint(page,"Feb 2026");await page.mouse.move(point.x,point.y);
  const tooltip=page.getByTestId("monthly-tooltip");await expect(tooltip).toBeVisible();
  await expect(tooltip.getByText("Feb 2026",{exact:true})).toBeVisible();
  await expect(tooltip.getByText("5,000,000 HUF",{exact:true})).toBeVisible();await expect(tooltip.getByText("6,000,000 HUF",{exact:true})).toBeVisible();
  expect(await page.locator(".recharts-active-dot").count()).toBeGreaterThan(0);
  const fonts=await page.evaluate(()=>({family:getComputedStyle(document.body).fontFamily,body:getComputedStyle(document.body).fontWeight,
    heading:getComputedStyle(document.querySelector("h1")!).fontWeight,
    local400:document.fonts.check('400 16px "Plus Jakarta Sans"',"Invoice document"),local600:document.fonts.check('600 16px "Plus Jakarta Sans"',"Total amount")}));
  expect(fonts.family).toContain("Plus Jakarta Sans");expect(fonts.body).toBe("400");expect(fonts.heading).toBe("600");expect(fonts.local400&&fonts.local600).toBe(true);expect(external).toEqual([]);
  const numeralWidths=await page.evaluate(()=>{
    const span=document.createElement("span");span.style.cssText='position:absolute;font:400 16px "Plus Jakarta Sans";font-variant-numeric:tabular-nums';document.body.append(span);
    const widths=[..."0123456789"].map(digit=>{span.textContent=digit;return Math.round(span.getBoundingClientRect().width*100);});span.remove();return widths;
  });expect(new Set(numeralWidths).size).toBe(1);
  await screenshot(page,"monthly-wide");
});

test("large signed tooltip values remain exact and keyboard month selection is equivalent",async({page})=>{
  await page.setViewportSize({width:1440,height:1000});await setup(page,huge);
  const point=await monthPoint(page,"Jan 2026");await page.mouse.move(point.x,point.y);
  const tooltip=page.getByTestId("monthly-tooltip");await expect(tooltip.getByText("-900,719,925,474,099,312,345 HUF",{exact:true})).toBeVisible();
  await expect(tooltip.getByText("900,719,925,474,099,312,346 HUF",{exact:true})).toBeVisible();
  await expect(page.locator(".recharts-reference-line")).toHaveCount(1);
  await screenshot(page,"monthly-huge-signed");
  await page.mouse.move(0,0);
  const chart=page.getByRole("application",{name:"Monthly incoming and outgoing amounts"});await chart.focus();
  await expect(tooltip.getByText("Jan 2026",{exact:true})).toBeVisible();
  await page.keyboard.press("ArrowRight");await expect(tooltip.getByText("Feb 2026",{exact:true})).toBeVisible();
  await page.keyboard.press("ArrowLeft");await expect(tooltip.getByText("Jan 2026",{exact:true})).toBeVisible();
  const picker=page.getByLabel("Exact monthly values");await picker.focus();await expect(picker).toBeFocused();
  const status=page.getByRole("status").filter({hasText:"Feb 2026"});
  await picker.selectOption("2026-02");await expect(status).toContainText("900,719,925,474,099,312,347 HUF");
  await page.getByText("View chart data as a table").click();await expect(page.getByRole("table",{name:"Monthly totals by direction"})).toBeVisible();
});

test("zero, tiny, negative, mixed and flat browser axes have distinct non-overlapping ticks",async({page})=>{
  let report:MonthlyReport=standard;
  await page.route("**/api/reports/monthly",route=>route.fulfill({json:report}));
  await page.route("**/api/reports/partners",route=>route.fulfill({json:{partners:[]}}));
  await page.route("**/api/invoices?**",route=>route.fulfill({json:{items:[],page:{limit:20,offset:0,total:0,nextOffset:null}}}));
  for(const [incomingHuf,outgoingHuf] of [["0","0"],["0","1"],["-1","0"],["-1","1"],["42","42"],["-42","-42"]]){
    report={months:[{month:"2026-01",incomingHuf,outgoingHuf}]};await page.goto("/");
    const ticks=page.locator(".monthly-y-tick");await expect(ticks.first()).toBeVisible();
    const texts=await ticks.allTextContents();expect(new Set(texts).size).toBe(texts.length);expect(texts).toContain("0");
    const boxes=(await ticks.evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {top:r.top,bottom:r.bottom};}))).sort((a,b)=>a.top-b.top);
    for(let i=1;i<boxes.length;i++)expect(boxes[i].top-boxes[i-1].bottom).toBeGreaterThan(4);
    if(incomingHuf.startsWith("-")||outgoingHuf.startsWith("-"))await expect(page.locator(".recharts-reference-line")).toHaveCount(1);
  }
});

test.describe("touch and narrow display",()=>{
  test.use({viewport:{width:375,height:812},hasTouch:true,isMobile:true});
  test("tap reveals exact values without document overflow; large axes stay contained",async({page})=>{
    await setup(page,huge);
    const point=await monthPoint(page,"Jan 2026");await page.locator(".recharts-wrapper").tap({position:point.relative});
    const tooltip=page.getByTestId("monthly-tooltip");await expect(tooltip).toBeVisible();
    await expect(tooltip.getByText("900,719,925,474,099,312,346 HUF",{exact:true})).toBeVisible();
    const tooltipBox=await tooltip.boundingBox();expect(tooltipBox).not.toBeNull();
    expect(tooltipBox!.x).toBeGreaterThanOrEqual(0);expect(tooltipBox!.x+tooltipBox!.width).toBeLessThanOrEqual(375);
    const clipped=await tooltip.evaluate(el=>{const r=el.getBoundingClientRect();let p=el.parentElement;while(p){const s=getComputedStyle(p),b=p.getBoundingClientRect();if(s.overflowX!=="visible"&&(r.left<b.left-1||r.right>b.right+1))return true;p=p.parentElement;}return false;});expect(clipped).toBe(false);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    const scroll=page.getByTestId("monthly-chart-scroll");expect(await scroll.evaluate(el=>el.scrollWidth>=el.clientWidth)).toBe(true);
    await screenshot(page,"monthly-narrow-touch");
  });
});

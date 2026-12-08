const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "../app/src/main/assets/html5/app.js"), "utf8");
const start = src.indexOf("  function drawChart()");
const fn = src.slice(start, src.indexOf("  // Event wiring", start));
for (const missing of [null, 0, undefined]) {
  const metrics = [40, 41, missing, 42, 43].map((hddTemp,i) => ({
    ts:new Date(i*60000).toISOString(), hddTemp, cpuTemp:45
  }));
  const legend={}, labels=[], edges=[], dots=[];
  let points=[], dashed=false;
  const color = () => "#123456";
  const ctx = new Proxy({
    beginPath(){points=[]}, moveTo(x,y){points.push(x)}, lineTo(x,y){points.push(x)},
    stroke(){if(dashed && points.length===2 && this.strokeStyle==="#123456") edges.push(points.slice())},
    setLineDash(d){dashed=d[0]===4}, arc(x,y){if(this.fillStyle==="#123456") dots.push(x)},
    fillText(t){labels.push(t)}, measureText(){return {width:25}},
    createLinearGradient(){return {addColorStop(){}}}
  }, {get:(o,k)=>k in o ? o[k] : ()=>{}});
  vm.runInNewContext(fn+";drawChart()", {state:{metrics,fanEvents:[]},window:{},
    document:{getElementById:id=>id==="metricsCanvas"?{getBoundingClientRect:()=>({width:330,height:150}),getContext:()=>ctx}:id==="chartLegend"?legend:{}},
    chartTab:0,chartRange:24,lastChartSignature:"",zoomScale:1,panFraction:0,touchedIdx:2,
    cpuTempColor:()=>"#654321",hddTempColor:color,COLOR_GREEN:"#00ff00",lerpHex:c=>c});
  assert.deepEqual(edges,[[38,108.5],[249.5,320]]);
  assert.deepEqual(dots,[38,108.5,249.5,320]);
  assert.ok(legend.innerHTML.includes("HDD: —"));
  assert.ok(labels.some(t=>t.includes("HDD: —")));
}
console.log("PASS: missing HDD samples split the line and omit the marker; legend and tooltip show a dash");

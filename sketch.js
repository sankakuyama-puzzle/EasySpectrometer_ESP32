// v4.2 - Persistent Settings on Reset & Smart Serial Reconnection

// ==========================================
// 1. 全グローバル変数の宣言
// ==========================================
let port, reader;
let inputBuffer = new Uint8Array();
let isConnected = false, isMeasuring = false;
let autoMode = true, autoScale = true;
let mode = 0; // 0:EMISS, 1:TRANS, 2:ABS
let hasDark = false, hasRef = false;
let smoothingSize = 5, exposureS = 0.5;
let lastReceiveMillis = 0, commError = false;

// ウォッチドッグ（5分間無操作でAutoModeに戻る）
let lastActivityMillis = 0;
const AUTO_RETURN_TIME = 300000; 

let intercept = 190.342, slope = 0.371801;
let currentYMax = 65535, targetYMax = 65535;

const ACTIVE_PIXEL_COUNT = 2048, DUMMY_OFFSET = 32, TOTAL_READ_PIXELS = 2086;
let samplingTarget = 1, samplingCounter = 0;
let samplingAccumulator = new Float32Array(ACTIVE_PIXEL_COUNT);
let isMeasureSequence = false, isDarkCalibSequence = false, isRefCalibSequence = false;

let intervalActive = false, intervalStepS = 10, intervalTargetCount = 5, intervalCurrentCount = 0, lastIntervalTriggerMillis = 0;
let intervalProjectName = "", intervalHistory = [], intervalTimestamps = [];

let rawData = new Float32Array(ACTIVE_PIXEL_COUNT).fill(0);
let processedData = new Float32Array(ACTIVE_PIXEL_COUNT).fill(0);
let darkBuffer = new Float32Array(ACTIVE_PIXEL_COUNT).fill(0);
let refBuffer = new Float32Array(ACTIVE_PIXEL_COUNT).fill(0); 

let overlayBuffer = new Float32Array(ACTIVE_PIXEL_COUNT).fill(0);
let hasOverlay = false;
let statusMsg = "System Ready. Please Connect.";

function setup() {
    const canvas = createCanvas(850, 550);
    canvas.parent('canvas-container');
    loadStoredCalibration(); 
    setupUIEvents();
    noSmooth(); 
    lastActivityMillis = millis();
}

function draw() {
    background(245);
    checkCommStatus();
    checkAutoReturn();

    if (isConnected && !isMeasuring && !commError) {
        if (autoMode || isMeasureSequence || isDarkCalibSequence || isRefCalibSequence) {
            sendRequest();
        } else if (intervalActive) {
            if (millis() - lastIntervalTriggerMillis > intervalStepS * 1000) {
                isMeasureSequence = true;
                lastIntervalTriggerMillis = millis(); 
                sendRequest();
            }
        }
    }

    processData();
    updateAutoScale();
    updateUI();
    drawGraphArea();
}

// ==========================================
// 2. 通信・接続管理
// ==========================================
async function initSerial() {
    try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 230400 });
        isConnected = true;
        commError = false;
        lastReceiveMillis = millis();
        statusMsg = "Connected.";
        readLoop();
    } catch (e) { 
        console.error(e); 
        statusMsg = "Connection Failed.";
    }
}

// スマートリセット：設定を維持したままポートだけ閉じる
async function disconnectSerial() {
    statusMsg = "Disconnecting...";
    isConnected = false; 
    isMeasuring = false;

    if (reader) {
        try {
            await reader.cancel();
            reader.releaseLock();
        } catch (e) {}
    }
    if (port) {
        try {
            await port.close();
        } catch (e) {}
    }
    port = null;
    reader = null;
    inputBuffer = new Uint8Array();
    statusMsg = "Port Reset. Ready to Reconnect.";
}

async function sendRequest() {
    if (!port || !port.writable) return;
    isMeasuring = true;
    try {
        const writer = port.writable.getWriter();
        await writer.write(new TextEncoder().encode("send\n"));
        writer.releaseLock();
    } catch (e) { commError = true; }
}

async function readLoop() {
    while (port && port.readable && isConnected) {
        reader = port.readable.getReader();
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                let nB = new Uint8Array(inputBuffer.length + value.length);
                nB.set(inputBuffer); nB.set(value, inputBuffer.length);
                inputBuffer = nB;
                parseBuffer();
            }
        } catch (e) { 
            if (isConnected) commError = true; 
            break;
        } finally {
            if (reader) reader.releaseLock();
        }
    }
}

function parseBuffer() {
    const packetSize = 4 + (TOTAL_READ_PIXELS * 2) + 4;
    while (inputBuffer.length >= packetSize) {
        let start = -1;
        for (let i = 0; i <= inputBuffer.length - 4; i++) {
            if (inputBuffer[i]===0 && inputBuffer[i+1]===0 && inputBuffer[i+2]===255 && inputBuffer[i+3]===255) {
                start = i; break;
            }
        }
        if (start === -1) { inputBuffer = inputBuffer.slice(-3); return; }
        if (inputBuffer.length < start + packetSize) return;

        let data = inputBuffer.slice(start + 4, start + 4 + TOTAL_READ_PIXELS * 2);
        for (let i = 0; i < ACTIVE_PIXEL_COUNT; i++) {
            let rI = (i + DUMMY_OFFSET) * 2;
            samplingAccumulator[i] += (65535 - (data[rI] | (data[rI+1] << 8)));
        }
        samplingCounter++; isMeasuring = false; lastReceiveMillis = millis(); commError = false;

        if (samplingCounter >= samplingTarget) {
            let avg = new Float32Array(ACTIVE_PIXEL_COUNT);
            for(let i=0; i<ACTIVE_PIXEL_COUNT; i++) avg[i] = samplingAccumulator[i] / samplingTarget;

            if (isDarkCalibSequence) {
                darkBuffer.set(avg); rawData.set(avg); hasDark = true; isDarkCalibSequence = false;
                statusMsg = "Dark Reference Stored.";
            } else if (isRefCalibSequence) {
                refBuffer.set(avg); rawData.set(avg); hasRef = true; isRefCalibSequence = false;
                statusMsg = "White Reference Stored.";
            } else {
                rawData.set(avg);
                if (intervalActive && isMeasureSequence) {
                    intervalCurrentCount++;
                    let now = new Date();
                    intervalHistory.push(new Float32Array(processedData));
                    intervalTimestamps.push(`${nf(now.getHours(),2)}${nf(now.getMinutes(),2)}${nf(now.getSeconds(),2)}`);
                    if (intervalCurrentCount >= intervalTargetCount) finalizeInterval();
                }
            }
            samplingCounter = 0; samplingAccumulator.fill(0); isMeasureSequence = false;
        }
        inputBuffer = inputBuffer.slice(start + packetSize);
    }
}

// ==========================================
// 3. 演算と描画
// ==========================================
function processData() {
    let temp = new Float32Array(ACTIVE_PIXEL_COUNT);
    for (let i = 0; i < ACTIVE_PIXEL_COUNT; i++) {
        let val = Math.max(rawData[i] - (hasDark ? darkBuffer[i] : 0), 0);
        if (mode === 0) temp[i] = val;
        else {
            let ref = Math.max(refBuffer[i] - (hasDark ? darkBuffer[i] : 0), 100);
            let t = val / ref;
            if (mode === 1) temp[i] = t * 100;
            else temp[i] = -Math.log10(Math.max(t, 0.001));
        }
    }
    if (smoothingSize > 0) {
        for (let i = 0; i < 2048; i++) {
            let s = 0, c = 0;
            for (let j = -smoothingSize; j <= smoothingSize; j++) {
                if (i+j >= 0 && i+j < 2048) { s += temp[i+j]; c++; }
            }
            processedData[i] = s / c;
        }
    } else processedData.set(temp);
}

function drawGraphArea() {
    let xO = 80, yO = 80, gW = width - 120, gH = height - 140;
    
    textStyle(NORMAL); noStroke(); textAlign(LEFT);
    fill(hasDark ? color(0, 150, 0) : color(150)); textSize(12);
    text("Dark: " + (hasDark?"ACTIVE":"None"), xO, yO - 35);
    fill(hasRef ? color(0, 150, 0) : color(150));
    text("Ref: " + (hasRef?"READY":"None"), xO + 110, yO - 35);
    if(hasOverlay) { fill(120); text("Overlay: ON", xO + 220, yO - 35); }

    let msg = isConnected ? (commError ? "Connection Error" : "Connected.") : statusMsg;
    if (isDarkCalibSequence) msg = `● CAPTURING DARK [${samplingCounter+1}/${samplingTarget}]...`;
    else if (isRefCalibSequence) msg = `● CAPTURING REF [${samplingCounter+1}/${samplingTarget}]...`;
    else if (intervalActive) msg = `● INTERVAL [${intervalCurrentCount}/${intervalTargetCount}] NEXT in ${Math.ceil(Math.max(0, (intervalStepS*1000 - (millis()-lastIntervalTriggerMillis))/1000))}s`;
    else if (samplingTarget > 1 && (autoMode || isMeasureSequence)) msg = `● AVG [${samplingCounter+1}/${samplingTarget}]...`;
    
    fill(0, 100, 200); textSize(14); text(msg, xO, yO - 12);
    fill(255); stroke(180); strokeWeight(1); rect(xO, yO, gW, gH);
    
    // 背景：信頼性低下エリア
    if (mode > 0 && hasRef) {
        let peakRef = 1;
        for(let i=0; i<2048; i++) {
            let r = refBuffer[i] - (hasDark ? darkBuffer[i] : 0);
            if(r > peakRef) peakRef = r;
        }
        noStroke(); fill(255, 200, 200, 80); 
        for(let i=0; i<2048; i++) {
            let r = refBuffer[i] - (hasDark ? darkBuffer[i] : 0);
            if (r < peakRef * 0.1) {
                let x = map(i, 0, 2048, xO, xO + gW);
                rect(x, yO, gW/2048 + 1, gH);
            }
        }
    }

    // 目盛り
    fill(100); noStroke(); textAlign(RIGHT); textSize(12);
    for (let i = 0; i <= 5; i++) {
        let val = i * (currentYMax / 5);
        let y = map(val, 0, currentYMax, yO + gH, yO);
        text((mode===0? Math.floor(val) : mode===1? Math.floor(val)+"%" : val.toFixed(1)), xO - 10, y + 5);
    }
    textAlign(CENTER);
    let startNM = Math.ceil((intercept) / 50) * 50;
    let endNM = intercept + 2048 * slope;
    for (let nm = startNM; nm <= endNM; nm += 50) {
        let pxIdx = (nm - intercept) / slope;
        let x = map(pxIdx, 0, 2048, xO, xO + gW);
        stroke(230); line(x, yO, x, yO + gH);
        noStroke(); fill(100); text(Math.floor(nm), x, yO + gH + 22);
    }

    if (hasOverlay) {
        stroke(180, 180, 180, 150); strokeWeight(1.5); noFill();
        beginShape();
        for (let i = 0; i < 2048; i++) vertex(map(i, 0, 2048, xO, xO+gW), map(overlayBuffer[i], 0, currentYMax, yO+gH, yO));
        endShape();
    }
    stroke(30, 100, 200); strokeWeight(3.5); noFill();
    beginShape();
    for (let i = 0; i < 2048; i++) {
        let y = map(processedData[i], 0, currentYMax, yO + gH, yO);
        if (y >= yO) vertex(map(i, 0, 2048, xO, xO+gW), y);
    }
    endShape();
}

// ==========================================
// 4. UI・イベント制御
// ==========================================
function setupUIEvents() {
    const listen = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = () => { lastActivityMillis = millis(); fn(); }; };
    listen('connectBtn', initSerial);
    listen('btnAutoMode', () => { autoMode = !autoMode; isMeasureSequence = false; });
    listen('btnAutoScale', () => { autoScale = !autoScale; });
    listen('btnMode', () => { mode = (mode + 1) % 3; rawData.fill(0); processedData.fill(0); hasOverlay = false; });
    listen('btnMeasure', () => { resetAccumulator(); isMeasureSequence = true; });
    listen('btnDarkCalib', () => { resetAccumulator(); isDarkCalibSequence = true; });
    listen('btnRefCalib', () => { resetAccumulator(); isRefCalibSequence = true; });
    
    listen('expPlus10', () => { exposureS += 1.0; updateExposure(); });
    listen('expPlus01', () => { exposureS += 0.1; updateExposure(); });
    listen('expMinus01', () => { exposureS = Math.max(0.5, exposureS - 0.1); updateExposure(); });
    listen('expMinus10', () => { exposureS = Math.max(0.5, exposureS - 1.0); updateExposure(); });
    listen('btnSmoothMore', () => { smoothingSize = Math.min(20, smoothingSize+1); });
    listen('btnSmoothLess', () => { smoothingSize = Math.max(0, smoothingSize-1); });
    for(let i=1; i<=5; i++) listen('avg'+i, () => { samplingTarget = i; resetAccumulator(); });
    
    listen('btnSetCurrent', () => { overlayBuffer.set(processedData); hasOverlay = true; });
    listen('btnClearOverlay', () => { hasOverlay = false; });
    listen('btnLoadCSV', loadCSVOverlay);
    listen('btnSaveCSV', () => {
        let memo = prompt("Name/Memo", "");
        if (memo !== null) saveCurrentCSV(memo);
    });
    listen('btnUpdateCali', () => {
        intercept = parseFloat(document.getElementById('inputIntercept').value);
        slope = parseFloat(document.getElementById('inputSlope').value);
        localStorage.setItem('spectrometer_intercept', intercept);
        localStorage.setItem('spectrometer_slope', slope);
    });
    listen('btnStepPlus', () => { intervalStepS += 5; });
    listen('btnStepMinus', () => { intervalStepS = Math.max(1, intervalStepS - 5); });
    listen('btnCountPlus', () => { intervalTargetCount++; });
    listen('btnCountMinus', () => { intervalTargetCount = Math.max(1, intervalTargetCount - 1); });
    listen('btnIntervalToggle', () => { 
        if(!intervalActive) {
            let name = prompt("Project Name", "exp");
            if(name === null) return;
            intervalProjectName = name.replace(/,/g, "_");
            intervalActive = true; intervalCurrentCount = 0; intervalHistory = []; intervalTimestamps = [];
            lastIntervalTriggerMillis = millis() - (intervalStepS * 1000); 
        } else {
            if(intervalHistory.length > 0) finalizeInterval(); 
            intervalActive = false;
        }
    });
    
    // RESET PORTの挙動：ページリロードせず、通信だけ切断する
    listen('btnResetPort', disconnectSerial);
}

function updateUI() {
    const busy = !isConnected || autoMode || isMeasureSequence || isDarkCalibSequence || isRefCalibSequence;
    document.getElementById('connectBtn').disabled = isConnected;
    document.getElementById('btnAutoMode').className = autoMode ? 'on' : '';
    document.getElementById('btnAutoScale').className = autoScale ? 'on' : '';
    document.getElementById('btnAutoMode').innerText = "AUTO MODE: " + (autoMode ? "ON" : "OFF");
    document.getElementById('btnMode').innerText = "MODE: " + (mode===0?"EMISS":mode===1?"TRANS":"ABS");
    document.getElementById('expLabel').innerText = `EXPOSURE: ${exposureS.toFixed(1)} s`;
    document.getElementById('smoothLabel').innerText = `SMOOTHING: ${smoothingSize}`;
    document.getElementById('intervalInfo').innerText = `Step: ${intervalStepS}s / Count: ${intervalTargetCount}`;
    document.getElementById('btnIntervalToggle').innerText = intervalActive ? "STOP INTERVAL" : "START INTERVAL";
    document.getElementById('btnIntervalToggle').className = intervalActive ? "btn-green active" : "btn-green";
    document.getElementById('btnMeasure').disabled = busy;
    document.getElementById('btnDarkCalib').disabled = busy;
    document.getElementById('btnRefCalib').disabled = (busy || mode === 0);
    document.getElementById('btnMode').disabled = busy;
    for(let i=1; i<=5; i++) {
        let b = document.getElementById('avg'+i);
        b.disabled = !isConnected || isMeasureSequence || intervalActive;
        if(samplingTarget === i) b.classList.add('active'); else b.classList.remove('active');
    }
    const dot = document.getElementById('comm-dot');
    dot.className = commError ? 'error' : (isMeasuring ? 'active' : '');
}

// ==========================================
// 5. 補助機能
// ==========================================
function updateAutoScale() {
    if (!autoScale) targetYMax = (mode === 0) ? 65535 : (mode === 1) ? 110 : 2.0;
    else {
        let m = 0.01; for (let v of processedData) if (v > m) m = v;
        if (hasOverlay) for (let v of overlayBuffer) if (v > m) m = v;
        targetYMax = m * 1.2;
        if (mode === 0 && targetYMax > 65535) targetYMax = 65535;
    }
    currentYMax += (targetYMax - currentYMax) * 0.1;
}

function checkAutoReturn() {
    if (isConnected && !autoMode && !intervalActive && !isMeasureSequence) {
        if (millis() - lastActivityMillis > AUTO_RETURN_TIME) {
            autoMode = true;
            statusMsg = "Auto return to prevent disconnection.";
        }
    }
}

async function sendExposure() {
    if (!port || !port.writable) return;
    const writer = port.writable.getWriter();
    await writer.write(new TextEncoder().encode(`exp:${Math.floor(exposureS * 1000)}\n`));
    writer.releaseLock();
    resetAccumulator();
}

function updateExposure() { exposureS = Math.min(60, Math.max(0.5, exposureS)); sendExposure(); }
function resetAccumulator() { samplingCounter = 0; samplingAccumulator.fill(0); }
function checkCommStatus() { if (isMeasuring && (millis() - lastReceiveMillis > (exposureS * 1000) + 5000)) commError = true; }

function saveCurrentCSV(memo) {
    let d = new Date();
    let pad = (n) => n.toString().padStart(2, '0');
    let ts = d.getFullYear().toString().slice(-2) + pad(d.getMonth()+1) + pad(d.getDate()) + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    let filename = `spd_${ts}.csv`;
    let modeText = (mode===0?"Emiss":mode===1?"Trans":"Abs");
    let content = `# Condition: Date=${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}, Mode=${modeText}, Exp=${exposureS.toFixed(1)}s, Avg=${samplingTarget}, Smooth=${smoothingSize}, Memo=${memo}\n`;
    content += "wavelength_nm,final_val,raw_count,dark_count,ref_count\n";
    for (let i = 0; i < ACTIVE_PIXEL_COUNT; i++) {
        let fv = (mode===2) ? processedData[i].toFixed(4) : processedData[i].toFixed(2);
        content += `${(intercept + i * slope).toFixed(3)},${fv},${rawData[i].toFixed(1)},${(hasDark ? darkBuffer[i] : 0).toFixed(1)},${(hasRef ? refBuffer[i] : 0).toFixed(1)}\n`;
    }
    triggerDownload(content, filename);
}

function finalizeInterval() {
    let d = new Date();
    let content = `# Condition: Date=${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()} ${nf(d.getHours(),2)}:${nf(d.getMinutes(),2)}:${nf(d.getSeconds(),2)}, Mode=${(mode===0?"Emiss":mode===1?"Trans":"Abs")}, Step=${intervalStepS}s, Project=${intervalProjectName}\n`;
    content += "wavelength_nm,dark_count,ref_count";
    for(let time of intervalTimestamps) content += `,${time}`;
    content += "\n";
    for (let i = 0; i < ACTIVE_PIXEL_COUNT; i++) {
        content += (intercept + i * slope).toFixed(3);
        content += `,${(hasDark ? darkBuffer[i] : 0).toFixed(1)},${(hasRef ? refBuffer[i] : 0).toFixed(1)}`;
        for (let j = 0; j < intervalHistory.length; j++) content += `,${intervalHistory[j][i].toFixed(4)}`;
        content += "\n";
    }
    triggerDownload(content, `SUMMARY_${intervalProjectName}_${d.getTime()}.csv`);
    intervalActive = false;
}

function triggerDownload(content, filename) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const link = document.body.appendChild(document.createElement("a"));
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    document.body.removeChild(link);
}

function loadStoredCalibration() {
    let s_int = localStorage.getItem('spectrometer_intercept');
    let s_slope = localStorage.getItem('spectrometer_slope');
    if(s_int) intercept = parseFloat(s_int);
    if(s_slope) slope = parseFloat(s_slope);
    document.getElementById('inputIntercept').value = intercept;
    document.getElementById('inputSlope').value = slope;
}

function loadCSVOverlay() {
    let input = document.createElement('input');
    input.type = 'file';
    input.onchange = e => {
        let file = e.target.files[0];
        let fr = new FileReader();
        fr.onload = ev => {
            let rows = ev.target.result.split('\n');
            let dataIdx = 0;
            for (let row of rows) {
                if (row.startsWith('#') || row.startsWith('wavelength') || row.trim()==="") continue;
                let cols = row.split(',');
                if (cols.length >= 2 && dataIdx < ACTIVE_PIXEL_COUNT) {
                    overlayBuffer[dataIdx] = parseFloat(cols[1]);
                    dataIdx++;
                }
            }
            hasOverlay = true;
        };
        fr.readAsText(file);
    };
    input.click();
}
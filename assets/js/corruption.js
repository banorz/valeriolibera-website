var corrupt_intervals = []
var defaultCorruptionProbability = 0.035
var minCorruption = 0.005
var maxCorruption = 0.33
var currentCorruptionProbability = defaultCorruptionProbability
// Forced mode lives in memory for the current page only ('chaos' | 'order' | null).
var corrupt_forcedMode = null;
// Cleanup: older versions persisted the forced mode; drop the stale key.
try { localStorage.removeItem("corrupt_forcedMode"); } catch (e) {}
var corrupt_reducedMotionCache = null;

// Single source for the user's "reduce motion" preference (read once per page).
function corrupt_reducedMotion(){
  if (corrupt_reducedMotionCache === null) {
    corrupt_reducedMotionCache = !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  return corrupt_reducedMotionCache;
}

// 'chaos' | 'order' | 'auto'
function corrupt_mode(){
  return corrupt_forcedMode === 'chaos' || corrupt_forcedMode === 'order' ? corrupt_forcedMode : 'auto';
}

// Probability actually applied: AUTO + reduced motion means no glitch,
// an explicit CHAOS is still honoured.
function corrupt_effectiveProbability(){
  var mode = corrupt_mode();
  if (mode === 'order') return 0;
  if (mode === 'chaos') return 0.8;
  if (corrupt_reducedMotion()) return 0;
  return currentCorruptionProbability;
}

function corrupt_checkProbability(callback){
  if (corrupt_forcedMode === 'order') {
    currentCorruptionProbability = 0.0;
    if(callback!=null) callback();
    corrupt_init();
    corrupt_notifyChange();
    return;
  }
  if (corrupt_forcedMode === 'chaos') {
    currentCorruptionProbability = 0.8;
    if(callback!=null) callback();
    corrupt_init();
    corrupt_notifyChange();
    return;
  }

  var dataCheck = localStorage.getItem("lastCorruptionCheck");
  if(dataCheck==null){
    corrupt_getProbability(callback)
    return;
  }
  var current = new Date(formatDate(new Date()));
  var given = new Date(formatDate(dataCheck));
  if(given < current){
    corrupt_getProbability(callback)
    return;
  }else{
    var corruption = localStorage.getItem("corruption");
    if(corruption==null){
      localStorage.removeItem("lastCorruptionCheck")
      corrupt_getProbability(callback)
      return;
    }
    if(corruption==0){
      localStorage.removeItem("corruption")
      localStorage.removeItem("lastCorruptionCheck")
      corrupt_getProbability(callback)
      return;
    }
    currentCorruptionProbability = parseFloat(corruption);
    if(callback!=null){
      callback()
    }
    corrupt_init()
  }
  corrupt_notifyChange();
}

function formatDate(date) {
  var date = new Date(date);
  var hours = date.getHours();
  var minutes = '00';
  var strTime = hours + ':' + minutes;
  return (date.getMonth()+1) + "/" + date.getDate() + "/" + date.getFullYear() + "  " + strTime;
}

function corrupt_getProbability(callback){
  counterGetStats(function(result){
    var maxValue = result.max_value
    var lastHourCount = result.last_hour
    var corruption = lastHourCount/maxValue/3
    corruption = corrupt_clamp(corruption,minCorruption,maxCorruption)
    var current = new Date()
    localStorage.setItem("lastCorruptionCheck",formatDate(current))
    localStorage.setItem("corruption",corruption)
    currentCorruptionProbability=parseFloat(corruption);
    if(callback!=null){
      callback()
    }
    corrupt_init()
    corrupt_notifyChange();
  },function(){
    currentCorruptionProbability=defaultCorruptionProbability;
    if(callback!=null){
      callback()
    }
    corrupt_init()
    corrupt_notifyChange();
  })
}

function corrupt_init(){
  var corrupt_elements = document.getElementsByClassName("corrupt-text")
  var corrupt_index
  for (var i = 0; i < corrupt_intervals.length; i++){
    window.clearInterval(corrupt_intervals[i])
  }
  corrupt_intervals = []
  for (corrupt_index = 0; corrupt_index < corrupt_elements.length; corrupt_index++) {
      var corrupt_element = corrupt_elements[corrupt_index]
      // Capture the original text only once per element: later calls may
      // happen while the text is already corrupted.
      corrupt_getOriginal(corrupt_element)
      var corrupt_destructive = corrupt_element.getAttribute("destructive")
      var corrupt_probability = corrupt_element.getAttribute("probability")
      corrupt_intervals[corrupt_index] = window.setInterval(corrupt_text,500,corrupt_element,corrupt_index,corrupt_destructive,corrupt_probability)
  }
}

// Original (uncorrupted) HTML, stored on the element itself.
function corrupt_getOriginal(element){
  if (element.corruptOriginalText === undefined) {
    element.corruptOriginalText = element.innerHTML
  }
  return element.corruptOriginalText
}

// Set new content for a corrupt-text element, making it the new original.
function corrupt_setText(element,html){
  element.innerHTML = html
  element.corruptOriginalText = element.innerHTML
}

function corrupt_restoreAll(){
  var corrupt_elements = document.getElementsByClassName("corrupt-text")
  for (var i = 0; i < corrupt_elements.length; i++) {
    var original = corrupt_getOriginal(corrupt_elements[i])
    if (corrupt_elements[i].innerHTML !== original) {
      corrupt_elements[i].innerHTML = original
    }
  }
}

// Random visible char that cannot break the HTML parser: excludes control
// chars/space (< 0x21), '<', '>', '&', DEL + C1 + NBSP (0x7F-0xA0) and surrogates.
function corrupt_randomChar(){
  var code
  do {
    code = Math.floor(Math.random() * 65536)
  } while (
    code < 0x21 ||
    code === 0x3C || code === 0x3E || code === 0x26 ||
    (code >= 0x7F && code <= 0xA0) ||
    (code >= 0xD800 && code <= 0xDFFF)
  )
  return String.fromCharCode(code)
}

function corrupt_text(element,index,isDestructive,corruptionProbability){
  if (corrupt_forcedMode === 'order' || (corrupt_forcedMode !== 'chaos' && corrupt_reducedMotion())) {
    var original = corrupt_getOriginal(element);
    if (element.innerHTML !== original) {
      element.innerHTML = original;
    }
    return;
  }

  var probability = currentCorruptionProbability;
  if (corrupt_forcedMode === 'chaos') {
    probability = 0.8;
  } else {
    probability = corrupt_clamp(probability, 0.01, 1);
  }

  if(!isDestructive){
    if(!(Math.random() >= 0.003)){
      element.innerHTML = corrupt_getOriginal(element)
    }
  }
  var text = element.innerHTML
  if(!(Math.random() >= probability)){
    var charIndex = corrupt_random(0,text.length)
    var resultText = corrupt_setCharAt(text,charIndex,corrupt_randomChar())
    element.innerHTML = resultText
  }
}

function corrupt_clamp(num, min, max) {
  return num <= min ? min : num >= max ? max : num
}

function corrupt_random(min,max){
  return Math.random() * (max - min) + min
}

function corrupt_setCharAt(str,index,chr) {
    if(index > str.length-1) return str
    return str.substr(0,index) + chr + str.substr(index+1)
}

function setForcedMode(mode) {
  corrupt_forcedMode = mode;

  if (mode === 'order') {
    currentCorruptionProbability = 0.0;
    // Restore all text elements instantly
    corrupt_restoreAll();
  } else if (mode === 'chaos') {
    currentCorruptionProbability = 0.8;
  } else {
    // Back to AUTO: restore the text and recompute the normal probability
    // (corrupt_checkProbability calls corrupt_init and corrupt_notifyChange).
    corrupt_restoreAll();
    currentCorruptionProbability = defaultCorruptionProbability;
    corrupt_checkProbability();
    return;
  }
  
  corrupt_init();
  corrupt_notifyChange();
}

// Notify listeners that the effective glitch probability/mode changed.
function corrupt_notifyChange() {
  var probability = corrupt_effectiveProbability();
  var mode = corrupt_mode();

  // Let pages react (e.g. home particles) without corruption.js knowing them.
  if (typeof window.CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('corruptionchange', {
      detail: { probability: probability, mode: mode }
    }));
  }
}

// Developer easter egg: call these from the browser console.
function chaos(){
  setForcedMode('chaos');
}
function order(){
  setForcedMode('order');
}
function auto(){
  setForcedMode(null);
}

console.log('> chaos()  order()  auto()');

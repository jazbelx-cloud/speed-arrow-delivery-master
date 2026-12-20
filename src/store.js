const KEY="jazbelx_delivery_master_02";
const seed={
  meta:{version:"0.2",seeded:true,supabasePublicConfig:{url:"https://vznwhugakgeqxruhjldn.supabase.co",anonKey:"sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ"}},
  orders:[],
  riders:[],
  merchants:[],
  vehicles:[],
  activity:[],
  notifications:[],
  syncOutbox:[],
  dispatchPlans:[]
};
let state;
function clone(x){return JSON.parse(JSON.stringify(x))}
export function load(){
  try{
    const raw=localStorage.getItem(KEY);
    if(raw){state=JSON.parse(raw);state.meta=state.meta||{};if(!state.meta.supabasePublicConfig?.url||!state.meta.supabasePublicConfig?.anonKey)state.meta.supabasePublicConfig={url:"https://vznwhugakgeqxruhjldn.supabase.co",anonKey:"sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ"};if(!Array.isArray(state.notifications))state.notifications=[];if(!Array.isArray(state.syncOutbox))state.syncOutbox=[];if(!Array.isArray(state.dispatchPlans))state.dispatchPlans=[];const demoRiderIds=new Set(["RD-001","RD-002","RD-003","RD-004"]),demoMerchantIds=new Set(["COM-001","COM-002","COM-003","COM-004"]),demoVehicleIds=new Set(["VH-01","VH-02","VH-03","VH-04"]),demoOrderIds=new Set(["SA-2601","SA-2602","SA-2603"]);state.orders=(state.orders||[]).filter(x=>!demoOrderIds.has(x.id));state.riders=(state.riders||[]).filter(x=>!demoRiderIds.has(x.id));state.merchants=(state.merchants||[]).filter(x=>!demoMerchantIds.has(x.id));state.vehicles=(state.vehicles||[]).filter(x=>!demoVehicleIds.has(x.id));if(state.meta.demoCleanupVersion!=="20261219-v2"){state.activity=[];state.notifications=[];state.syncOutbox=[];state.dispatchPlans=[];state.meta.demoCleanupVersion="20261219-v2";save()}return state}
  }catch(e){console.warn("No se pudo leer almacenamiento local",e)}
  state=clone(seed);save();return state;
}
export function save(){localStorage.setItem(KEY,JSON.stringify(state))}
export function db(){if(!state)load();return state}
export function update(fn){fn(db());save();return state}
export function exportData(){return JSON.stringify(db(),null,2)}
export function importData(obj){
  const required=["orders","riders","merchants","vehicles","activity"];
  if(!obj||!required.every(k=>Array.isArray(obj[k])))throw new Error("El archivo no tiene el formato esperado.");
  state={...obj,notifications:Array.isArray(obj.notifications)?obj.notifications:[],syncOutbox:Array.isArray(obj.syncOutbox)?obj.syncOutbox:[],dispatchPlans:Array.isArray(obj.dispatchPlans)?obj.dispatchPlans:[],meta:{version:"0.2",seeded:false,importedAt:new Date().toISOString()}};save();return state;
}

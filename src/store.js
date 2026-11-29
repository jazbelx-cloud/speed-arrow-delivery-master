const KEY="jazbelx_delivery_master_02";
const seed={
  meta:{version:"0.2",seeded:true,supabasePublicConfig:{url:"https://vznwhugakgeqxruhjldn.supabase.co",anonKey:"sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ"}},
  orders:[
    {id:"SA-2601",merchantId:"COM-001",customer:"María G.",phone:"",origin:"Rice Box Centro",destination:"Centro, Ciudad Obregón",notes:"",amount:185,status:"preparing",riderId:"",createdAt:"2026-11-28T12:42:00.000Z"},
    {id:"SA-2602",merchantId:"COM-002",customer:"Carlos R.",phone:"",origin:"Ja&Be Norte",destination:"Norte, Ciudad Obregón",notes:"",amount:240,status:"assigned",riderId:"RD-002",createdAt:"2026-11-28T12:38:00.000Z"},
    {id:"SA-2603",merchantId:"COM-003",customer:"Andrea L.",phone:"",origin:"Café Nómada",destination:"Centro, Ciudad Obregón",notes:"",amount:128,status:"on_route",riderId:"RD-002",createdAt:"2026-11-28T12:31:00.000Z"}
  ],
  riders:[
    {id:"RD-001",name:"Luis Alberto",phone:"",vehicleId:"VH-01",status:"available",active:true},
    {id:"RD-002",name:"Mariana Soto",phone:"",vehicleId:"VH-02",status:"busy",active:true},
    {id:"RD-003",name:"José Manuel",phone:"",vehicleId:"VH-03",status:"available",active:true},
    {id:"RD-004",name:"Carlos Vega",phone:"",vehicleId:"VH-04",status:"offline",active:true}
  ],
  merchants:[
    {id:"COM-001",name:"Rice Box Centro",type:"Restaurante",zone:"Centro",address:"Ciudad Obregón",active:true},
    {id:"COM-002",name:"Ja&Be Norte",type:"Bebidas",zone:"Norte",address:"Ciudad Obregón",active:true},
    {id:"COM-003",name:"Café Nómada",type:"Restaurante",zone:"Centro",address:"Ciudad Obregón",active:true}
  ],
  vehicles:[
    {id:"VH-01",type:"Motocicleta",plate:"",capacity:"Ligera",status:"available"},
    {id:"VH-02",type:"Motocicleta",plate:"",capacity:"Ligera",status:"busy"},
    {id:"VH-03",type:"Automóvil",plate:"",capacity:"Mediana",status:"available"},
    {id:"VH-04",type:"Bicicleta",plate:"",capacity:"Ligera",status:"maintenance"}
  ],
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
    if(raw){state=JSON.parse(raw);state.meta=state.meta||{};if(!state.meta.supabasePublicConfig?.url||!state.meta.supabasePublicConfig?.anonKey)state.meta.supabasePublicConfig={url:"https://vznwhugakgeqxruhjldn.supabase.co",anonKey:"sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ"};if(!Array.isArray(state.notifications))state.notifications=[];if(!Array.isArray(state.syncOutbox))state.syncOutbox=[];if(!Array.isArray(state.dispatchPlans))state.dispatchPlans=[];return state}
  }catch(e){console.warn("No se pudo leer almacenamiento local",e)}
  state=clone(seed);save();return state;
}
export function save(){localStorage.setItem(KEY,JSON.stringify(state))}
export function db(){if(!state)load();return state}
export function update(fn){fn(db());save();return state}
export function resetDemo(){state=clone(seed);save();return state}
export function exportData(){return JSON.stringify(db(),null,2)}
export function importData(obj){
  const required=["orders","riders","merchants","vehicles","activity"];
  if(!obj||!required.every(k=>Array.isArray(obj[k])))throw new Error("El archivo no tiene el formato esperado.");
  state={...obj,notifications:Array.isArray(obj.notifications)?obj.notifications:[],syncOutbox:Array.isArray(obj.syncOutbox)?obj.syncOutbox:[],dispatchPlans:Array.isArray(obj.dispatchPlans)?obj.dispatchPlans:[],meta:{version:"0.2",seeded:false,importedAt:new Date().toISOString()}};save();return state;
}

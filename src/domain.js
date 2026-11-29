export const statuses={
  pending:"Pendiente",accepted:"Aceptado",preparing:"En preparación",ready:"Listo para recoger",
  assigned:"Repartidor asignado",picked_up:"Recolectado",on_route:"En camino",delivered:"Entregado",cancelled:"Cancelado"
};
const transitions={
 pending:["accepted","cancelled"],
 accepted:["preparing","cancelled"],
 preparing:["ready","cancelled"],
 ready:["assigned","cancelled"],
 assigned:["picked_up","cancelled"],
 picked_up:["on_route"],
 on_route:["delivered"],
 delivered:[],cancelled:[]
};
export function canTransition(from,to){return (transitions[from]||[]).includes(to)}
export function nextStatuses(status){return (transitions[status]||[]).map(k=>({value:k,label:statuses[k]}))}
export function nextId(prefix,items){
 const max=items.reduce((m,x)=>{const n=Number(String(x.id).replace(prefix+"-",""));return Number.isFinite(n)?Math.max(m,n):m},2600);
 return `${prefix}-${max+1}`;
}
export function addActivity(db,title,detail){
 db.activity.unshift({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()),title,detail,at:new Date().toISOString()});
 db.activity=db.activity.slice(0,250);
}
export function riderForOrder(db,order){
 return db.riders.find(r=>r.id===order.riderId)?.name||"Sin asignar";
}
export function activeOrdersForRider(db,riderId){
 return db.orders.filter(o=>o.riderId===riderId&&!['delivered','cancelled'].includes(o.status));
}
export function availableRiders(db,excludeOrderId=null){
 return db.riders.filter(r=>{
  if(!r.active||!['available','busy'].includes(r.status))return false;
  const load=activeOrdersForRider(db,r.id).filter(o=>o.id!==excludeOrderId).length;
  if(load>=2)return false;
  if(!r.vehicleId)return true;
  const vehicle=db.vehicles.find(v=>v.id===r.vehicleId);
  return !!vehicle&&['available','busy'].includes(vehicle.status);
 });
}
export function reassignRejectedOrder(db,orderId){
 const order=db.orders.find(o=>o.id===orderId);
 if(!order||order.status!=='assigned'||!order.riderId)return {ok:false,reason:'El pedido no tiene una asignación activa para rechazar.'};
 const previous=db.riders.find(r=>r.id===order.riderId);
 const previousId=order.riderId;
 const otherActive=activeOrdersForRider(db,previousId).filter(o=>o.id!==orderId);
 if(previous&&!otherActive.length){
  previous.status='available';
  if(previous.vehicleId){const vehicle=db.vehicles.find(v=>v.id===previous.vehicleId);if(vehicle&&vehicle.status==='busy')vehicle.status='available';}
 }
 order.riderId='';
 const candidates=availableRiders(db,orderId).filter(r=>r.id!==previousId)
  .map(r=>({...r,activeLoad:activeOrdersForRider(db,r.id).filter(o=>o.id!==orderId).length}))
  .sort((a,b)=>a.activeLoad-b.activeLoad||a.id.localeCompare(b.id));
 const next=candidates[0];
 if(!next){
  order.status='ready';
  addActivity(db,'Reasignación sin candidato',`Pedido ${orderId}: ${previous?.name||previousId} rechazó la asignación. No había repartidor elegible con menos de dos pedidos activos; pedido devuelto a la cola.`);
  return {ok:true,assigned:false,previousRiderId:previousId,reason:'No hay otro repartidor elegible. El pedido volvió a la cola como Listo.'};
 }
 order.riderId=next.id; order.status='assigned'; next.status='busy';
 if(next.vehicleId){const vehicle=db.vehicles.find(v=>v.id===next.vehicleId);if(vehicle)vehicle.status='busy';}
 addActivity(db,'Reasignación automática',`Pedido ${orderId}: ${previous?.name||previousId} rechazó la asignación. Nuevo repartidor: ${next.name} (${next.id}). Carga activa previa: ${next.activeLoad}/2.`);
 return {ok:true,assigned:true,previousRiderId:previousId,riderId:next.id,reason:`Pedido reasignado automáticamente a ${next.name}.`};
}
export function validateOrder(f){
 if(!f.customer?.trim())return "Escribe el nombre del cliente.";
 if(!f.merchantId)return "Selecciona un comercio.";
 if(!f.destination?.trim())return "Escribe el destino de entrega.";
 if(!Number.isFinite(Number(f.amount))||Number(f.amount)<0)return "El importe debe ser un número igual o mayor que cero.";
 return "";
}

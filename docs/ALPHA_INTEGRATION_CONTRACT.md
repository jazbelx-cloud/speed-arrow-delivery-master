# Contrato de integración ALPHA OS

DELIVERY MASTER permanece independiente. Alpha podrá abrirlo como módulo anfitrión, pero pedidos, repartidores, comercios, vehículos, estados y permisos pertenecen al dominio Delivery.

Contexto propuesto:
```ts
type AlphaModuleContext = {
  host: "alpha-os";
  moduleId: "jazbelx.delivery.master";
  moduleVersion: "0.2.0";
  theme?: "light" | "dark";
  locale?: string;
  onRequestClose?: () => void;
};
```
Esto no implementa todavía integración con Alpha.

## Persistencia
0.2 usa `localStorage` como adaptador local. Una fase posterior deberá introducir repositorio local/servidor detrás de una interfaz de dominio, sin que la UI dependa directamente de Supabase.

## Seguridad pendiente
Antes de multiusuario o producción: autenticación, autorización por rol/tenant, validación en servidor, auditoría confiable, cifrado/gestión de secretos y pruebas de seguridad.

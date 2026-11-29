# Activación del registro remoto de repartidores

## Qué incorpora este paquete

- Alta de cuenta mediante Supabase Auth (`/auth/v1/signup`).
- Registro autenticado mediante `public.register_speed_arrow_rider`.
- Captura de nombre, teléfono, correo, contraseña y tipo de vehículo (motocicleta, automóvil o bicicleta).
- Captura opcional de placa/identificación, marca, modelo y año.
- El backend crea la solicitud con `onboarding_status='applicant'`, disponibilidad `offline` y vehículo `pending`.
- La clave pública y URL se configuran desde Datos y respaldo. El access token se conserva solo en memoria.

## Configuración requerida antes de aceptar solicitudes

1. Abrir Datos y respaldo → Configurar URL y clave pública de Supabase.
2. Usar la URL del proyecto `JAZBELX-DELIVERY-NETWORK` y su clave `anon`/publishable. Nunca usar `service_role`.
3. En Supabase Auth, revisar la política de registro y desactivar la confirmación de correo si se requiere que el alta sea inmediata, tal como se decidió para el lanzamiento. Si la confirmación sigue activa, el frontend informa que no recibió sesión y no afirma que el repartidor quedó registrado.
4. Publicar el sitio únicamente después de configurar las variables públicas en el entorno y probar el flujo con una cuenta de prueba.

## Límites conocidos

- El formulario no carga documentos todavía; no se habilitó Storage ni políticas de documentos.
- La ciudad de operación se informa como Ciudad Obregón, pero la función RPC actual no guarda una columna de ciudad.
- El panel de revisión administrativa remota todavía no está implementado. La solicitud queda pendiente en las tablas oficiales; la aprobación debe hacerse mediante un flujo administrativo autorizado, no desde el navegador público.
- No hay registro E2E real ejecutado en este paquete. Las pruebas incluidas son pruebas de contrato estático/local.
- No se despliega automáticamente ni modifica la configuración de Auth.

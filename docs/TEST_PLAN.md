# Plan de pruebas manuales 0.2

1. Abrir Resumen y confirmar indicadores calculados.
2. Crear pedido con cliente, comercio, destino e importe válido.
3. Intentar guardar pedido sin cliente o destino; debe bloquearse.
4. Editar pedido y confirmar que conserva el mismo ID.
5. Avanzar pedido por estados permitidos; no debe saltar etapas.
6. Llevar pedido a Listo, asignar repartidor disponible y confirmar que queda ocupado.
7. Marcar entregado y confirmar liberación del repartidor/vehículo.
8. Registrar repartidor, cambiar disponibilidad, suspender y reactivar.
9. Registrar comercio y vehículo; editar ambos.
10. Recargar Chrome y comprobar que los cambios permanecen.
11. Exportar respaldo JSON e importarlo.
12. Probar diseño en pantalla móvil y escritorio.

La prueba manual no sustituye pruebas automatizadas ni auditoría de seguridad.

13. En un pedido asignado, registrar el rechazo del repartidor y confirmar que el sistema libera al anterior si no tiene otros pedidos activos.
14. Confirmar que el pedido se asigna a otro repartidor elegible disponible; si no existe candidato, debe volver a Listo.
15. Confirmar que la actividad registra rechazo, decisión y resultado de la reasignación.

16. Reasignación: rechazar un pedido asignado y verificar que se elija un repartidor activo elegible.
17. Capacidad: un repartidor con un pedido activo puede recibir un segundo; con dos no debe aparecer como candidato.
18. Vehículo: excluir repartidores cuyo vehículo esté en mantenimiento o no exista.
19. Liberación: si el repartidor anterior conserva otro pedido activo, debe seguir ocupado.
20. Sin candidatos: el pedido debe volver a Listo y quedar registrada la causa en Actividad.

## Motor inteligente Nivel 1
21. Abrir Despacho y confirmar recomendaciones solo para pedidos `ready` sin repartidor.
22. Confirmar que se prioriza al repartidor elegible con menor carga activa.
23. Confirmar que un repartidor con un pedido activo puede ser recomendado para un segundo.
24. Confirmar que perfiles suspendidos y vehículos no operativos quedan excluidos.
25. Confirmar que la recomendación no modifica el pedido ni asigna automáticamente.
26. Confirmar que el panel informa que no dispone de GPS, distancia ni ETA y no afirma compatibilidad de rutas.

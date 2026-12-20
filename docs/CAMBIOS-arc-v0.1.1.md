# h10x-lend-arc v0.1.1 · 20 de diciembre de 2026

- Para el VPS: el proyecto vive en el usuario `harc`, con su propia caja (paquete `harc-infra`), aparte de `hlend` y de los demás proyectos.
- Nuevos `scripts/instalar-herramientas.sh` e `scripts/instalar-node.sh` (los de la versión de Hedera): Node 22 en `~/.local/node`, comprobado con su SHA-256, y Foundry en `~/.foundry`, solo para `harc`.
- README: pasos con `harc-shell`.
- Los contratos y las pruebas no cambian respecto a la v0.1.0.

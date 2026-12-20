# h10x-lend-arc v0.3.2 · 20 de diciembre de 2026

- La verificación funciona (Morpho y AdaptiveCurveIrm verificados en el explorador), pero el explorador empezó a contestar HTTP 429 (demasiadas peticiones) y los reintentos, de 30 s en total, no bastaban.
- `verificar-contratos.mjs`: 8 s entre contratos (`PAUSA_S` lo cambia), consulta el estado cada 6 s y, ante un 429, espera lo que pida el explorador (`Retry-After`) o 30 s, 1, 2, 4 y 5 min antes de dar ese contrato por pendiente. Enseña cuántos lleva. Se puede cortar y relanzar: salta los ya verificados.

# H10X Lend on Arc

Borrow USDC or EURC against tokenized US stocks on [Arc](https://arc.io), Circle's stablecoin-native L1.

- **Live app (testnet):** [lend.h10xindex.xyz](https://lend.h10xindex.xyz/?red=arc) (the Arc version runs at lendingarc.h10xindex.xyz; lend.h10xindex.xyz is the entry for H10X Lend on Arc and Hedera)
- **Network:** Arc testnet, chain ID 5042002. Addresses in [`deployments/`](deployments/).
- **Verified source:** all 89 deployed contracts are verified on Sourcify, for example [Morpho Blue](https://repo.sourcify.dev/5042002/0xB2f8d9A3a2c5d883d6CF089B51DF06C3ce79D6F3) and [the H10X Oracle of the tNVDA/USDC market](https://repo.sourcify.dev/5042002/0xC07bF7F4298ef360757F41bD7e61ac931539a98D). Full list with links: [docs/CONTRACTS.md](docs/CONTRACTS.md).
- **Status:** testnet prototype. Not audited. Test tokens have no value.

## How it works

- **Lending core:** unmodified [Morpho Blue](https://github.com/morpho-org/morpho-blue) (vendored in
  `contracts/vendor/morpho-blue`). One isolated market per stock: 11 markets lending USDC and 4 lending EURC.
- **H10X Oracle** (`contracts/src/oraculo/H10XOracle.sol`): combines one to three independent price sources and
  enforces five rules. It rejects stale prices and sources that disagree, and slows large jumps with a circuit
  breaker. It never accepts a stock split on its own, and gives the liquidation auction a short exclusive window after
  a sharp drop. With no fresh price the market is closed: no new borrows and no liquidations at stale prices.
- **Price sources:** Chainlink equity feeds and the SODAX oracle, published on Arc by the feeder
  (`scripts/alimentador.mjs`) during NYSE hours. `FuenteChainlink` reads Chainlink feeds deployed on Arc directly.
  `FuenteCruzada` prices a stock in euros for the EURC markets.
- **Dutch-auction liquidations:** `PreLiquidacionSubasta` (between the pre-LLTV and the LLTV) and `LiquidadorSubasta`
  (after a sharp drop). The liquidator's bonus grows over time, and what is left goes back to the borrower.
- **Auto-repay:** borrowers pre-fund a budget in `EscudoH10X` with a trigger and a target health factor. The protector
  agent (`scripts/agente-protector.mjs`) repays debt from that budget before a liquidation. Only the borrower can
  withdraw the budget.
- **Liquidation keeper** (`scripts/keeper.mjs`, rules in `scripts/lib/keeper.mjs`): an open-source reference
  liquidator that signs with a Circle developer-controlled wallet. It opens pre-liquidation auctions, waits for a
  minimum bonus, and liquidates through `LiquidadorSubasta` during the exclusive window or through Morpho otherwise.
- **Demo market** (`contracts/script/DemoArc.s.sol`): a test stock with a manually set price and a short circuit
  breaker, so the auctions and the keeper can be shown live at any time (`scripts/demo.mjs`).

## Circle integrations

| Circle product | What it does here | Where in the code |
| --- | --- | --- |
| USDC | Loan token and gas on Arc | `contracts/script/PlataformaArc.s.sol`, `web/sitio/app.js` |
| EURC | Loan token of the EURC markets | `contracts/script/V04Arc.s.sol`, `contracts/src/oraculo/FuenteCruzada.sol` |
| CCTP V2 + Forwarding Service | Moves USDC between Arc and five testnets; Circle completes the mint on arrival | `web/sitio/app.js` (`tarifaCctp`, `datosQuemar`, `esperarReenvio`) |
| Wallets: Modular Wallets | Passkey (Face ID) smart account, gas sponsored by Circle, several calls in one user operation | `web/passkey-src/passkey.js`, `web/sitio/app.js` (`enviarLote`) |
| Wallets: developer-controlled | The protector agent signs `proteger()` through Circle's API | `scripts/lib/circle.mjs`, `scripts/agente-protector.mjs` |

## Repository layout

| Path | Contents |
| --- | --- |
| `contracts/src` | Oracle and price sources, auctions, platform helpers, `EscudoH10X` |
| `contracts/script` | Foundry deployment scripts for Arc testnet |
| `contracts/test` | Unit, attack, invariant and fuzz tests |
| `contracts/vendor/morpho-blue` | Morpho Blue, unmodified |
| `scripts` | Deployment wrappers, price feeder, protector agent, liquidation keeper, contract verification (Node, no dependencies) |
| `web` | Static site, WalletConnect and passkey modules, Caddy config, browser tests |
| `deployments` | Arc testnet addresses |
| `docs` | Design notes and changelogs (in Spanish) |

## Build and test

Requires Foundry (`forge`, or Arc's build `arc-forge`) and Node 20 or later.

```
bash scripts/preparar.sh            # pins forge-std, builds, checks bytecode fingerprints, runs the tests
forge test
node scripts/pruebas-alimentador.mjs
node scripts/pruebas-agente.mjs
node scripts/pruebas-keeper.mjs
```

The browser tests for the web are in [`web/pruebas`](web/pruebas/LEEME.md).

## Deploy on Arc testnet

```
node scripts/cuenta-nueva.mjs                 # deployer account, written to .env (mode 600)
bash scripts/desplegar.sh                     # simulate; then --enviar to broadcast
bash scripts/desplegar-v04.sh                 # EscudoH10X and the EURC markets; then --enviar
bash scripts/desplegar-demo.sh                # demo market with a manual price; then --enviar
node scripts/verificar-contratos.mjs --sourcify
```

The feeder, the protector agent and the keeper run as services (`scripts/alimentador.sh`, `scripts/agente.sh`,
`scripts/keeper.sh`). The web is built
and installed as described in [`web/LEEME.md`](web/LEEME.md).

## Security

The lending core is unmodified Morpho Blue. Our own contracts went through an internal security campaign: attack
scenarios, invariants, fuzzing and bytecode fingerprints (`docs/hedera/SEGURIDAD.md`). There is no third-party audit
yet. See [SECURITY.md](SECURITY.md) to report a vulnerability.

Code comments and internal docs are in Spanish.

## License

GPL-2.0-or-later ([LICENSE](LICENSE)). Morpho Blue keeps its own licenses in `contracts/vendor/morpho-blue`.

H10X team · https://github.com/h10xteam · info@h10xindex.xyz

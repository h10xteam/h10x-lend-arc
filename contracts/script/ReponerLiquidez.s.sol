// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Script, console2} from "forge-std/Script.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";

interface IUsdcArcReponer {
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title ReponerLiquidez
/// @author H10X team
/// @notice Completa lo que un envío cortado de PlataformaArc dejó a medias y que `--resume` no repite: la liquidez
///         de los mercados cuyo `supply` falló y el USDC para el gas del alimentador. Lee las direcciones de
///         deployments/arc-testnet.json y solo actúa donde falta algo; si no falta nada, no envía nada.
/// @dev    Variables: ARC_CLAVE (del .env, la de la cuenta de despliegue) y ARC_USDC_ALIMENTADOR (18 decimales).
contract ReponerLiquidez is Script {
    uint256 internal constant CHAIN_ID_ARC_TESTNET = 5042002;
    address internal constant USDC = 0x3600000000000000000000000000000000000000;
    string internal constant RUTA = "deployments/arc-testnet.json";

    function run() external {
        require(block.chainid == CHAIN_ID_ARC_TESTNET, "solo Arc testnet (chain ID 5042002)");
        uint256 clave = vm.envUint("ARC_CLAVE");
        address yo = vm.addr(clave);
        string memory json = vm.readFile(RUTA);
        require(vm.parseAddress(vm.parseJsonString(json, ".despliegue")) == yo, "ARC_CLAVE no es la cuenta de despliegue");

        IMorpho morpho = IMorpho(vm.parseAddress(vm.parseJsonString(json, ".morpho")));
        address alimentador = vm.parseAddress(vm.parseJsonString(json, ".alimentador"));
        uint256 liquidez = vm.parseUint(vm.parseJsonString(json, ".liquidezPorMercado"));
        uint256 gasAlimentador = vm.envOr("ARC_USDC_ALIMENTADOR", uint256(0));
        require(address(morpho).code.length > 0, "Morpho no existe: el despliegue no ha llegado tan lejos");

        // Qué falta, antes de enviar nada.
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".mercados[", vm.toString(n), "]"))) ++n;
        Id[] memory ids = new Id[](n);
        uint256[] memory falta = new uint256[](n);
        uint256 totalFalta;
        for (uint256 i; i < n; ++i) {
            ids[i] = Id.wrap(vm.parseBytes32(vm.parseJsonString(json, string.concat(".mercados[", vm.toString(i), "].id"))));
            // Un mercado sin crear (lastUpdate 0) no es cosa de este script: lo crea --reanudar.
            if (morpho.market(ids[i]).lastUpdate == 0) continue;
            uint256 hay = morpho.market(ids[i]).totalSupplyAssets;
            if (hay < liquidez) {
                falta[i] = liquidez - hay;
                totalFalta += falta[i];
            }
        }
        uint256 alAlimentador = alimentador.balance == 0 ? gasAlimentador : 0;

        if (totalFalta == 0 && alAlimentador == 0) {
            console2.log("No falta nada: ni liquidez en los mercados creados ni USDC para el alimentador.");
            return;
        }
        require(
            yo.balance >= totalFalta * 1e12 + alAlimentador + 0.5e18,
            "falta USDC en la cuenta de despliegue (pide mas en faucet.circle.com)"
        );

        vm.startBroadcast(clave);
        for (uint256 i; i < n; ++i) {
            if (falta[i] == 0) continue;
            MarketParams memory mp = morpho.idToMarketParams(ids[i]);
            IUsdcArcReponer(USDC).approve(address(morpho), falta[i]);
            morpho.supply(mp, falta[i], 0, yo, "");
            console2.log("liquidez repuesta en el mercado", i, falta[i]);
        }
        if (alAlimentador > 0) {
            (bool ok,) = alimentador.call{value: alAlimentador}("");
            require(ok, "no se pudo enviar USDC al alimentador");
            console2.log("USDC para el gas del alimentador (18 decimales)", alAlimentador);
        }
        vm.stopBroadcast();

        for (uint256 i; i < n; ++i) {
            if (morpho.market(ids[i]).lastUpdate != 0) {
                require(morpho.market(ids[i]).totalSupplyAssets >= liquidez, "sigue faltando liquidez");
            }
        }
    }
}

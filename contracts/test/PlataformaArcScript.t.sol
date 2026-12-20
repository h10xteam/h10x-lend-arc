// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {AccionPrueba} from "../src/plataforma/AccionPrueba.sol";
import {PlataformaArc} from "../script/PlataformaArc.s.sol";
import {TokenArcPrueba} from "./mocks/TokenArcPrueba.sol";

/// @notice El script de despliegue de Arc testnet, ejecutado en local: un USDC de prueba en la dirección del USDC de
/// Arc (0x3600…) y el chain ID de Arc testnet. Comprueba lo que monta antes de enviarlo a la red.
contract PlataformaArcScriptTest is Test {
    using MarketParamsLib for MarketParams;

    address internal constant USDC = 0x3600000000000000000000000000000000000000;
    string internal constant SALIDA = "deployments/prueba-script.json";
    uint256 internal constant CLAVE = 0xA11CE;

    address internal yo;
    address internal alimentador = makeAddr("alimentador");

    function setUp() public {
        vm.chainId(5042002);
        vm.etch(USDC, address(new TokenArcPrueba("USD Coin", "USDC", 6)).code);
        yo = vm.addr(CLAVE);
        TokenArcPrueba(USDC).mint(yo, 50e6);
        vm.deal(yo, 50e18);
        vm.setEnv("ARC_CLAVE", vm.toString(CLAVE));
        vm.setEnv("ARC_ALIMENTADOR", vm.toString(alimentador));
        vm.setEnv("ARC_LIQUIDEZ_USDC", "1000000");
        vm.setEnv("ARC_USDC_ALIMENTADOR", "2000000000000000000");
        vm.setEnv("ARC_SALIDA", SALIDA);
    }

    function test_script_montaLaPlataforma() public {
        PlataformaArc s = new PlataformaArc();
        s.run();

        IMorpho morpho = s.morpho();
        assertEq(morpho.owner(), yo, "Morpho es de la cuenta de despliegue");
        assertEq(s.numMercados(), 11);
        assertEq(alimentador.balance, 2e18, "USDC para el gas del alimentador");
        assertEq(TokenArcPrueba(USDC).balanceOf(address(morpho)), 11e6, "1 USDC de liquidez por mercado");
        assertEq(s.pizarraChainlink().OWNER(), alimentador);
        assertEq(s.pizarraSodax().OWNER(), alimentador);

        for (uint256 i; i < 11; ++i) {
            PlataformaArc.Mercado memory m = s.mercado(i);
            Id id = m.mp.id();
            assertEq(morpho.market(id).totalSupplyAssets, 1e6);
            assertEq(m.mp.loanToken, USDC);
            assertEq(address(m.oraculo.GARANTIA()), address(m.token));
            assertEq(m.oraculo.SUBASTA(), address(s.liquidador()));
            assertEq(m.token.decimals(), 8);
            // Sin precio: el oráculo espera al alimentador.
            vm.expectRevert();
            m.oraculo.price();
        }

        string memory json = vm.readFile(SALIDA);
        assertEq(vm.parseJsonAddress(json, ".morpho"), address(morpho));
        assertEq(vm.parseJsonAddress(json, ".mercados[0].token"), address(s.mercado(0).token));
        assertEq(vm.parseJsonString(json, ".mercados[7].grupo"), "C");
        vm.removeFile(SALIDA);
    }

    function test_script_soloEnArcTestnet() public {
        vm.chainId(1);
        PlataformaArc s = new PlataformaArc();
        vm.expectRevert(bytes("solo Arc testnet (chain ID 5042002)"));
        s.run();
    }

    function test_accionPrueba_sinCrearMas() public {
        AccionPrueba t = new AccionPrueba("Test NVIDIA", "tNVDA", yo, 1_000e8);
        assertEq(t.totalSupply(), 1_000e8);
        assertEq(t.balanceOf(yo), 1_000e8);
        vm.prank(yo);
        t.transfer(alimentador, 5e8);
        assertEq(t.balanceOf(alimentador), 5e8);
        vm.prank(alimentador);
        vm.expectRevert(AccionPrueba.SaldoInsuficiente.selector);
        t.transfer(yo, 6e8);
        vm.expectRevert(AccionPrueba.DireccionCero.selector);
        new AccionPrueba("x", "x", address(0), 1);
    }
}

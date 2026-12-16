{ config, lib, pkgs, ... }: {
  imports = [ ./layer-2.nix ];
  services.bench = [ { name = "layer-3"; port = 9003; } ];
  environment.etc."bench-layer-3".text = "layer 3";
}

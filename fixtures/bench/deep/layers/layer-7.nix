{ config, lib, pkgs, ... }: {
  imports = [ ./layer-6.nix ];
  services.bench = [ { name = "layer-7"; port = 9007; } ];
  environment.etc."bench-layer-7".text = "layer 7";
}

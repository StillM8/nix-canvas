{ config, lib, pkgs, ... }: {
  imports = [ ./layer-4.nix ];
  services.bench = [ { name = "layer-5"; port = 9005; } ];
  environment.etc."bench-layer-5".text = "layer 5";
}

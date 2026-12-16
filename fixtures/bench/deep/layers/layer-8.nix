{ config, lib, pkgs, ... }: {
  imports = [ ./layer-7.nix ];
  services.bench = [ { name = "layer-8"; port = 9008; } ];
  environment.etc."bench-layer-8".text = "layer 8";
}

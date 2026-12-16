{ config, lib, pkgs, ... }: {
  imports = [ ./layer-1.nix ];
  services.bench = [ { name = "layer-2"; port = 9002; } ];
  environment.etc."bench-layer-2".text = "layer 2";
}

{
  description = "NixCanvas test fixture — a small but non-trivial NixOS configuration";

  inputs = {
    # Pinned to the branch matching NixOS 26.11 (report §1: proposed initial
    # support target). The lock file is the authority; this is only the source.
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
    in
    {
      nixosConfigurations.host = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          ./configuration.nix

          # A second, separate module so the import graph has more than one
          # node and the "who contributed this option?" view has something to
          # show.
          ./modules/extra.nix
        ];
      };

      packages = {
        ${system} = {
          default = pkgs.hello;
          sample = pkgs.cowsay;
        };
      };

      # A development environment. The dev-environment scope reads the
      # packages a devShell provides.
      devShells = {
        ${system} = {
          default = pkgs.mkShell {
            packages = [
              pkgs.curl
              pkgs.jq
              pkgs.ripgrep
            ];
          };
          extra = pkgs.mkShell {
            packages = [ pkgs.cowsay ];
          };
        };
      };
    };
}
